//! Field-level security of Arconte documents (arconte-field-permissions T1: S2, S3, S4, S7):
//! `arconte_documents.<field>:read|edit` (migration 0078), closed by default, over the public API.

use super::*;
use crate::arconte_fields::field_grants;

const OBJECT_EDIT: [&str; 3] = [
    "app.arconte:visible",
    "arconte_documents:read",
    "arconte_documents:edit",
];

/// A user with the object capabilities (and the approve tool is not needed) plus exactly `fields`
/// as field grants (`<field>:<action>` pairs).
async fn user_with_fields(object: &[&str], fields: &[(&str, &str)]) -> String {
    let mut grants: Vec<String> = object.iter().map(ToString::to_string).collect();
    grants.extend(
        fields
            .iter()
            .map(|(f, a)| format!("arconte_documents.{f}:{a}")),
    );
    user_with_exact(ACME, &grants).await
}

/// Every stored column an edit or a re-read could touch, as one comparable string.
async fn stored(id: Uuid) -> String {
    sqlx::query_scalar(
        "SELECT concat_ws('|', status, supplier_name, buyer_name, document_number, currency, \
           total_amount::text, cae, corrected_fields::text, human_touched::text, \
           updated_at::text, (SELECT count(*) FROM arconte_document_lines l \
                              WHERE l.document_id = d.id)::text) \
         FROM arconte_documents d WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

async fn reading_jobs(id: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM jobs WHERE queue = 'arconte.read' AND payload::text LIKE $1",
    )
    .bind(format!("%{id}%"))
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_field_without_edit_is_refused_and_nothing_is_written() {
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Original SA")).await;
    // Object edit, and `:edit` on the supplier only.
    let user = user_with_fields(&OBJECT_EDIT, &[("supplierName", "edit")]).await;
    let before = stored(id).await;

    // (a) The supplier is editable but the buyer is not: the whole call is refused.
    let res = patch(
        ACME,
        &doc_path(id),
        &user,
        json!({"supplierName": "Cambiado SA", "buyerName": "Intruso"}),
    )
    .await;
    let body = res.problem(403, "FIELD_PERMISSION", None);
    assert_eq!(body["errors"][0]["pointer"], "/buyerName", "{body}");
    assert_eq!(body["errors"].as_array().unwrap().len(), 1, "{body}");
    assert_eq!(
        stored(id).await,
        before,
        "a refused edit writes nothing, not even the allowed field"
    );

    // A field that is readable but not editable and holds the same value is not a change: allowed.
    let reader = user_with_fields(
        &OBJECT_EDIT,
        &[("supplierName", "edit"), ("currency", "read")],
    )
    .await;
    let same = patch(ACME, &doc_path(id), &reader, json!({"currency": "ARS"})).await;
    same.ok(200);

    // Lines are one field of their own.
    let lines = json!({"lines": [{"description": "Item", "quantity": 1}]});
    patch(ACME, &doc_path(id), &user, lines)
        .await
        .problem(403, "FIELD_PERMISSION", None);
    assert_eq!(stored(id).await, before);

    // (b) The field it may edit goes through.
    let ok = patch(
        ACME,
        &doc_path(id),
        &user,
        json!({"supplierName": "Cambiado SA"}),
    )
    .await
    .ok(200);
    assert_eq!(ok["supplierName"], "Cambiado SA");
    let name: String =
        sqlx::query_scalar("SELECT supplier_name FROM arconte_documents WHERE id = $1")
            .bind(id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(name, "Cambiado SA");

    // No field grant at all: closed by default, whatever the object grant says.
    let none = user_with_fields(&OBJECT_EDIT, &[]).await;
    let (other, _) = insert_doc(ACME, &Seed::new("review")).await;
    let before = stored(other).await;
    patch(ACME, &doc_path(other), &none, json!({"letter": "B"}))
        .await
        .problem(403, "FIELD_PERMISSION", None);
    assert_eq!(stored(other).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_hidden_field_is_no_value_oracle_for_patch() {
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Proveedor reservado")).await;
    // Object edit, `:edit` on the CAE only: the supplier is hidden, the currency readable.
    let user = user_with_fields(&OBJECT_EDIT, &[("cae", "edit"), ("currency", "read")]).await;
    let before = stored(id).await;
    let confidence = |id| async move {
        sqlx::query_scalar::<_, String>(
            "SELECT field_confidence::text FROM arconte_documents WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
    };
    let conf = confidence(id).await;

    let guess = |v: Value| json!({ "supplierName": v });
    let equal = patch(
        ACME,
        &doc_path(id),
        &user,
        guess(json!("Proveedor reservado")),
    )
    .await;
    let equal = equal.problem(403, "FIELD_PERMISSION", None);
    let other = patch(ACME, &doc_path(id), &user, guess(json!("otro"))).await;
    let other = other.problem(403, "FIELD_PERMISSION", None);
    let (mut equal_body, mut other_body) = (equal.clone(), other.clone());
    equal_body.as_object_mut().unwrap().remove("traceId");
    other_body.as_object_mut().unwrap().remove("traceId");
    assert_eq!(
        equal_body, other_body,
        "equal and different guesses answer alike"
    );
    assert_eq!(equal["errors"][0]["pointer"], "/supplierName");

    // The line items are one hidden field too, whatever they hold.
    patch(ACME, &doc_path(id), &user, json!({"lines": []}))
        .await
        .problem(403, "FIELD_PERMISSION", None);
    assert_eq!(stored(id).await, before);
    assert_eq!(confidence(id).await, conf);

    // Readable but not editable, unchanged: still accepted.
    patch(ACME, &doc_path(id), &user, json!({"currency": "ARS"}))
        .await
        .ok(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_field_without_read_is_not_returned() {
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Visible SA")).await;
    // Reads the supplier (read) and the currency (edit implies read); nothing else.
    let user = user_with_fields(
        &["app.arconte:visible", "arconte_documents:read"],
        &[("supplierName", "read"), ("currency", "edit")],
    )
    .await;

    let doc = get(ACME, &doc_path(id), &user).await.ok(200);
    assert_eq!(doc["supplierName"], "Visible SA");
    assert_eq!(doc["currency"], "ARS");
    for hidden in [
        "supplierTaxId",
        "totalAmount",
        "cae",
        "documentNumber",
        "issueDate",
    ] {
        assert!(doc[hidden].is_null(), "{hidden} leaked: {doc}");
    }
    assert!(doc["lines"].is_null(), "lines leaked: {doc}");
    assert_eq!(doc["supplierForeign"], false);

    // The list answers the same way, and the document stays whole for the one who may read all.
    let list = get(ACME, &format!("{API}/documents"), &user).await.ok(200);
    let listed = list["documents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["id"] == id.to_string())
        .expect("the document is listed");
    assert_eq!(listed["supplierName"], "Visible SA");
    assert!(listed["supplierTaxId"].is_null(), "{listed}");
    assert!(listed["totalAmount"].is_null(), "{listed}");

    let full = user_with(ACME, &["app.arconte:visible", "arconte_documents:read"]).await;
    let doc = get(ACME, &doc_path(id), &full).await.ok(200);
    assert_eq!(doc["totalAmount"], "1210.50");
    assert_eq!(doc["supplierTaxId"], "30-71234567-8");

    // An edit grant on the object does not read: no field grant, an empty document.
    let closed = user_with_fields(&["app.arconte:visible", "arconte_documents:read"], &[]).await;
    let doc = get(ACME, &doc_path(id), &closed).await.ok(200);
    assert!(
        doc["supplierName"].is_null() && doc["totalAmount"].is_null(),
        "{doc}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn reprocess_needs_edit_on_every_field() {
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    // Every field but `lines`.
    let mut grants: Vec<String> = OBJECT_EDIT.iter().map(ToString::to_string).collect();
    grants.extend(
        field_grants("edit")
            .into_iter()
            .filter(|g| !g.contains(".lines:")),
    );
    let user = user_with_exact(ACME, &grants).await;
    let before = stored(id).await;
    let jobs = reading_jobs(id).await;
    post(ACME, &format!("{}/reprocess", doc_path(id)), &user, None)
        .await
        .problem(403, "FIELD_PERMISSION", None);
    assert_eq!(
        stored(id).await,
        before,
        "a refused re-read changes nothing"
    );
    assert_eq!(status_of(id).await, "review");
    assert_eq!(reading_jobs(id).await, jobs, "and enqueues no reading");

    // With every field, it works.
    let all = user_with(ACME, &OBJECT_EDIT).await;
    post(ACME, &format!("{}/reprocess", doc_path(id)), &all, None)
        .await
        .ok(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn migration_0078_keeps_what_object_edit_and_read_holders_could_do() {
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Antes SA")).await;
    // A set as it was before 0078: object grants only.
    let editor = user_with_fields(&OBJECT_EDIT, &[]).await;
    let reader = user_with_fields(&["app.arconte:visible", "arconte_documents:read"], &[]).await;
    patch(
        ACME,
        &doc_path(id),
        &editor,
        json!({"supplierName": "Despues SA"}),
    )
    .await
    .problem(403, "FIELD_PERMISSION", None);
    assert!(
        get(ACME, &doc_path(id), &reader).await.ok(200)["supplierName"].is_null(),
        "closed before the migration"
    );

    // Run the migration twice (it is idempotent) as the superuser, like the migrator.
    let pool = sql().await;
    for _ in 0..2 {
        sqlx::raw_sql(include_str!(
            "../../migrations/0078_arconte_field_grants.sql"
        ))
        .execute(&pool)
        .await
        .unwrap();
    }

    // The editor edits every field again; the reader reads them (and only reads).
    let all = json!({
        "documentType": "Remito", "letter": "B", "supplierName": "Despues SA",
        "supplierForeign": true, "supplierTaxId": "30-11111111-1", "buyerName": "Comprador",
        "buyerTaxId": "30-22222222-2", "pointOfSale": "0009", "documentNumber": "00000077",
        "issueDate": "2026-05-01", "dueDate": "2026-06-01", "paymentTerms": "30 dias",
        "currency": "USD", "netAmount": "100.00", "nonTaxedAmount": "1.00",
        "vatAmount": "21.00", "perceptionsAmount": "2.00", "totalAmount": "124.00",
        "cae": "99999999999999", "caeDueDate": "2026-07-01",
        "lines": [{"description": "Item", "quantity": 2, "unitPrice": 50, "amount": 100}]
    });
    let done = patch(ACME, &doc_path(id), &editor, all).await.ok(200);
    assert_eq!(done["supplierName"], "Despues SA");
    assert_eq!(done["totalAmount"], "124.00");
    assert_eq!(done["lines"].as_array().unwrap().len(), 1);
    let read = get(ACME, &doc_path(id), &reader).await.ok(200);
    assert_eq!(read["supplierName"], "Despues SA");
    assert_eq!(read["cae"], "99999999999999");
    assert_eq!(read["lines"].as_array().unwrap().len(), 1);
    // The reader's grants stayed read-only.
    patch(ACME, &doc_path(id), &reader, json!({"letter": "C"}))
        .await
        .problem(403, "FORBIDDEN", None);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn checks_and_alerts_that_quote_a_hidden_field_are_dropped() {
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Cita SA")).await;
    let validation = json!([
        {"code": "SUPPLIER_TAX_ID", "severity": "ERROR", "field": "supplierTaxId",
         "message": "El CUIT 30-71234567-8 no es válido."},
        {"code": "DUPLICATE", "severity": "ERROR", "field": "documentNumber",
         "message": "ARC-000001 ya existe con el mismo CUIT, tipo, punto de venta y número."},
        {"code": "QR", "severity": "WARN", "message": "No se encontró un código QR fiscal."}
    ]);
    let alerts = json!([
        {"code": "OLD_DATE", "level": "info", "label": "Documento antiguo",
         "message": "Se emitió hace 186 días.", "field": "issueDate"},
        {"code": "TWIN", "level": "warn", "label": "Posible repetido",
         "message": "Mismo proveedor, importe y fecha que ARC-000020."}
    ]);
    sqlx::query(
        "UPDATE arconte_documents SET validation = $2::text::jsonb, alerts = $3::text::jsonb, \
           field_confidence = '{\"supplierTaxId\": 40, \"supplierName\": 99}'::jsonb, \
           corrected_fields = ARRAY['supplierTaxId','supplierName'] WHERE id = $1",
    )
    .bind(id)
    .bind(validation.to_string())
    .bind(alerts.to_string())
    .execute(&sql().await)
    .await
    .unwrap();
    let user = user_with_fields(
        &["app.arconte:visible", "arconte_documents:read"],
        &[("supplierName", "read")],
    )
    .await;
    let doc = get(ACME, &doc_path(id), &user).await.ok(200);
    let codes = |key: &str| -> Vec<String> {
        doc[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["code"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(codes("validation"), ["QR"], "{doc}");
    assert!(codes("alerts").is_empty(), "{doc}");
    assert_eq!(doc["fieldConfidence"], json!({"supplierName": 99}));
    assert_eq!(doc["correctedFields"], json!(["supplierName"]));
    assert!(!doc.to_string().contains("30-71234567-8"), "{doc}");

    // The one who reads every field still gets all of it.
    let full = user_with(ACME, &["app.arconte:visible", "arconte_documents:read"]).await;
    let doc = get(ACME, &doc_path(id), &full).await.ok(200);
    assert_eq!(doc["validation"].as_array().unwrap().len(), 3);
    assert_eq!(doc["alerts"].as_array().unwrap().len(), 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn list_filters_search_and_sort_never_reach_a_hidden_field() {
    let token = token("Fls");
    let a = format!("{token} Alfa SA");
    let (a_id, _) = insert_doc(ACME, &Seed::new("review").supplier(&a)).await;
    let (b_id, _) = insert_doc(
        ACME,
        &Seed::new("review").supplier(&format!("{token} Beta SA")),
    )
    .await;
    let object = ["app.arconte:visible", "arconte_documents:read"];
    let sees = user_with_fields(
        &object,
        &[("supplierName", "read"), ("totalAmount", "read")],
    )
    .await;
    let blind = user_with_fields(&object, &[("totalAmount", "read")]).await;
    let ids_of = |list: &Value| -> Vec<String> {
        list["documents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d["id"].as_str().unwrap().to_string())
            .collect()
    };
    let list = |user: String, query: String| async move {
        get(ACME, &format!("{API}/documents?{query}"), &user).await
    };
    let (a_s, b_s) = (a_id.to_string(), b_id.to_string());

    // The supplier filter and the search by name narrow for who may read the name...
    let by_filter = list(sees.clone(), format!("supplier={token}%20Alfa"))
        .await
        .ok(200);
    assert_eq!(ids_of(&by_filter), std::slice::from_ref(&a_s));
    let by_search = list(sees.clone(), format!("q={token}%20Alfa"))
        .await
        .ok(200);
    assert_eq!(ids_of(&by_search), std::slice::from_ref(&a_s));
    // ... for who may not, the supplier filter is left out (both documents come back) and the
    // search only looks at the columns it may read (the name never matches: nothing is revealed).
    let blind_list = list(blind.clone(), format!("supplier={token}%20Alfa"))
        .await
        .ok(200);
    let ids = ids_of(&blind_list);
    assert!(ids.contains(&a_s) && ids.contains(&b_s), "{blind_list}");
    assert!(blind_list["documents"][0]["supplierName"].is_null());
    let blind_search = list(blind.clone(), format!("q={token}%20Alfa"))
        .await
        .ok(200);
    assert!(ids_of(&blind_search).is_empty(), "{blind_search}");
    // Sorting by a hidden field is refused like an unknown order; a readable one still sorts.
    list(blind.clone(), "sort=supplierName:asc".into())
        .await
        .problem(400, "VALIDATION_ERROR", None);
    list(blind.clone(), "sort=totalAmount:asc".into())
        .await
        .ok(200);
    list(sees, "sort=supplierName:asc".into()).await.ok(200);
    // A total filter on a hidden total is ignored too.
    let no_total = user_with_fields(&object, &[("supplierName", "read")]).await;
    let all = list(no_total, "minTotal=99999999".into()).await.ok(200);
    assert!(ids_of(&all).contains(&a_s), "{all}");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn export_needs_read_on_every_field_and_a_refusal_exports_nothing() {
    let (id, _) = insert_doc(ACME, &Seed::new("approved")).await;
    let tool = "tool.arconte_export:execute";
    let mut some: Vec<String> = vec![tool.to_string(), "app.arconte:visible".to_string()];
    some.extend(
        field_grants("read")
            .into_iter()
            .filter(|g| !g.contains(".cae:")),
    );
    let partial = user_with_exact(ACME, &some).await;
    let body = json!({"ids": [id]});
    post(
        ACME,
        &format!("{API}/documents/export"),
        &partial,
        Some(body.clone()),
    )
    .await
    .problem(403, "FIELD_PERMISSION", None);
    assert_eq!(status_of(id).await, "approved", "nothing was exported");

    let mut every: Vec<String> = vec![tool.to_string(), "app.arconte:visible".to_string()];
    every.extend(field_grants("read"));
    let full = user_with_exact(ACME, &every).await;
    let res = post(ACME, &format!("{API}/documents/export"), &full, Some(body)).await;
    assert_eq!(res.status.as_u16(), 200, "{}", res.text());
    assert_eq!(status_of(id).await, "exported");
}

/// Uploads one PDF as acme's admin and returns `(document id, file bytes)`.
async fn upload_original(marker: &str) -> (Uuid, Vec<u8>) {
    let bytes = format!("%PDF-1.4\n% {marker}\n%%EOF\n").into_bytes();
    let mut body = Vec::new();
    body.extend_from_slice(b"--B\r\n");
    body.extend_from_slice(
        b"Content-Disposition: form-data; name=\"files\"; filename=\"factura.pdf\"\r\n\r\n",
    );
    body.extend_from_slice(&bytes);
    body.extend_from_slice(b"\r\n--B--\r\n");
    let admin_token = admin(ACME).await;
    let url = format!(
        "{}{API}/documents/upload",
        env("TENANCY_BASE_URL").trim_end_matches('/')
    );
    let res = reqwest::Client::new()
        .post(url)
        .header("host", ACME)
        .header("content-type", "multipart/form-data; boundary=B")
        .bearer_auth(admin_token)
        .body(body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 200);
    let json: Value = res.json().await.unwrap();
    assert_eq!(json["files"][0]["accepted"], true, "{json}");
    (
        json["files"][0]["documentId"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap(),
        bytes,
    )
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_original_file_needs_read_on_every_field() {
    let marker = format!("fls-{}", Uuid::now_v7());
    let (id, bytes) = upload_original(&marker).await;
    let path = format!("{}/file", doc_path(id));

    // Object read and every field read but `cae`: refused, no file bytes in the answer.
    let mut some: Vec<String> = vec![
        "app.arconte:visible".into(),
        "arconte_documents:read".into(),
    ];
    some.extend(
        field_grants("read")
            .into_iter()
            .filter(|g| !g.contains(".cae:")),
    );
    let partial = user_with_exact(ACME, &some).await;
    let res = get(ACME, &path, &partial).await;
    let body = res.problem(403, "FIELD_PERMISSION", None);
    assert_eq!(body["errors"][0]["pointer"], "/cae", "{body}");
    assert!(
        !String::from_utf8_lossy(&res.bytes).contains(&marker),
        "a refusal carries no file bytes"
    );
    // The detail (file name, notes) stays under object read.
    get(ACME, &doc_path(id), &partial).await.ok(200);

    // Every field read: served.
    let mut every = some.clone();
    every.push("arconte_documents.cae:read".into());
    let full = user_with_exact(ACME, &every).await;
    let res = get(ACME, &path, &full).await;
    assert_eq!(res.status.as_u16(), 200, "{}", res.text());
    assert_eq!(res.bytes, bytes);

    // setup:manage (the admin) passes.
    let res = get(ACME, &path, &admin(ACME).await).await;
    assert_eq!(res.status.as_u16(), 200);
    assert_eq!(res.bytes, bytes);
}
