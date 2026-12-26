//! Laboratorio → Casos (L4a, S13-S19): `/api/v1/admin/lab/cases`. Every test starts with no case
//! in acme nor globex (the suite runs one test at a time).

use vantegrate_core_types::arconte_documents::FIELD_KEYS;

use super::*;

const CASES: &str = "/api/v1/admin/lab/cases";
const LAB: &str = "tool.agent-lab:execute";

async fn exec(sql_text: &str) {
    sqlx::query(sql_text).execute(&sql().await).await.unwrap();
}

async fn count(sql_text: &str) -> i64 {
    sqlx::query_scalar(sql_text)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

/// No case in acme nor globex, and somebody of acme who may use the Laboratory.
async fn start() -> String {
    for table in ["lab_cases", "lab_case_suppliers"] {
        exec(&format!(
            "DELETE FROM {table} WHERE tenant_id IN \
             (SELECT id FROM tenants WHERE slug IN ('acme', 'globex'))"
        ))
        .await;
    }
    user_with(ACME, &[LAB]).await
}

fn file() -> Vec<u8> {
    pdf(&token("case-"))
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn values(fields: &[(&str, &str)]) -> Value {
    fields
        .iter()
        .map(|(f, v)| json!({ "field": f, "value": v }))
        .collect()
}

fn draft(bytes: &[u8], fields: &[(&str, &str)]) -> Value {
    json!({ "base64": b64(bytes), "fileName": "factura secreta.pdf", "severe": false,
        "fields": values(fields), "lines": [], "reading": null })
}

async fn post(t: &str, path: &str, body: Value) -> Raw {
    raw(Method::POST, ACME, path, Some(t), Some(body)).await
}

async fn create(t: &str, body: Value) -> Raw {
    post(t, CASES, body).await
}

async fn created(t: &str, fields: &[(&str, &str)]) -> Value {
    create(t, draft(&file(), fields)).await.ok(201)
}

fn id_of(case: &Value) -> String {
    case["summary"]["id"].as_str().unwrap().to_string()
}

async fn list(t: &str) -> Value {
    get(ACME, CASES, t).await.ok(200)
}

async fn detail(t: &str, id: &str) -> Value {
    get(ACME, &format!("{CASES}/{id}"), t).await.ok(200)
}

async fn patch(t: &str, id: &str, body: Value) -> Raw {
    raw(
        Method::PATCH,
        ACME,
        &format!("{CASES}/{id}"),
        Some(t),
        Some(body),
    )
    .await
}

async fn group(t: &str, ids: &[&str], group: &str) -> Value {
    post(
        t,
        &format!("{CASES}/group"),
        json!({ "ids": ids, "group": group }),
    )
    .await
    .ok(200)
}

/// The group of each of `ids`, as the list says.
async fn groups(t: &str, ids: &[&str]) -> Vec<String> {
    let cases = list(t).await["cases"].as_array().unwrap().clone();
    ids.iter()
        .map(|id| {
            let case = cases.iter().find(|c| c["id"] == *id).unwrap();
            case["group"].as_str().unwrap().to_string()
        })
        .collect()
}

fn value<'a>(case: &'a Value, field: &str) -> &'a Value {
    &case["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["field"] == field)
        .unwrap()["value"]
}

fn pointer(problem: &Value) -> &str {
    problem["errors"][0]["pointer"].as_str().unwrap()
}

/// The supplier keys of acme.
async fn suppliers() -> Vec<String> {
    sqlx::query_scalar(
        "SELECT supplier_key FROM lab_case_suppliers s \
         WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') \
           AND EXISTS (SELECT 1 FROM lab_cases c WHERE c.tenant_id = s.tenant_id \
                       AND c.supplier_key = s.supplier_key) ORDER BY 1",
    )
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn a_case_is_kept_and_corrected_datum_by_datum() {
    let t = start().await;
    let bytes = file();
    let mut body = draft(
        &bytes,
        &[
            ("documentType", "Factura"),
            ("supplierName", "  Ferretería Sur S.A. "),
            ("supplierTaxId", "30712345671"),
            ("pointOfSale", "0004"),
            ("documentNumber", "00000012"),
            ("issueDate", "2026-06-18"),
            ("currency", "ars"),
            ("totalAmount", "1210.00"),
            ("dueDate", "  "),
        ],
    );
    body["lines"] = json!([{ "lineNumber": 1, "code": "T-10", "description": "Tornillos",
        "quantity": "10", "unit": "u", "unitPrice": "50", "vatRate": "21", "amount": "500" }]);
    body["reading"] = json!({ "model": "read/good", "lines": body["lines"].clone(), "fields": [
        { "field": "documentType", "value": "Factura", "confidence": null },
        { "field": "supplierName", "value": "Ferretería Sur S.A.", "confidence": 95 },
        { "field": "supplierTaxId", "value": "30-71234567-1", "confidence": 95 },
        { "field": "pointOfSale", "value": "0004", "confidence": 95 },
        { "field": "documentNumber", "value": "00000013", "confidence": 60 },
        { "field": "issueDate", "value": "2026-06-18", "confidence": 95 },
        { "field": "currency", "value": "ARS", "confidence": 95 },
        { "field": "totalAmount", "value": "1210", "confidence": 95 },
    ]});
    let case = create(&t, body).await.ok(201);
    let id = id_of(&case);
    assert_eq!(case["revision"], 1);
    assert_eq!(case["contentType"], "application/pdf");
    assert_eq!(case["readModel"], "read/good");
    let summary = &case["summary"];
    assert_eq!(summary["fileName"], "factura secreta.pdf");
    assert_eq!(summary["supplierName"], "Ferretería Sur S.A.");
    assert_eq!(summary["supplierTaxId"], "30-71234567-1");
    assert_eq!(summary["currency"], "ARS");
    assert_eq!(summary["totalAmount"], "1210.00");
    assert_eq!(summary["origin"], "upload");
    assert_eq!(summary["group"], "improve");
    assert_eq!(summary["copies"], 1);
    assert_eq!(summary["corrected"], 1, "the number only: {case}");
    let keys: Vec<&str> = case["fields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["field"].as_str().unwrap())
        .collect();
    assert_eq!(keys, FIELD_KEYS[..20]);
    assert_eq!(value(&case, "dueDate"), &Value::Null);
    assert_eq!(case["lines"][0]["quantity"], "10");

    let changed = patch(
        &t,
        &id,
        json!({ "revision": 1, "severe": true,
            "fields": [{ "field": "totalAmount", "value": "1300.50" },
                       { "field": "currency", "value": null }] }),
    )
    .await
    .ok(200);
    assert_eq!(changed["revision"], 2);
    assert_eq!(changed["summary"]["severe"], true);
    assert_eq!(value(&changed, "totalAmount"), "1300.50");
    assert_eq!(value(&changed, "currency"), &Value::Null);
    for field in [
        "supplierName",
        "supplierTaxId",
        "documentNumber",
        "issueDate",
    ] {
        assert_eq!(value(&changed, field), value(&case, field), "{field}");
    }
    assert_eq!(changed["lines"], case["lines"]);
    assert_eq!(changed["summary"]["corrected"], 3);

    // Somebody else's revision changes nothing.
    patch(
        &t,
        &id,
        json!({ "revision": 1, "severe": false, "lines": [] }),
    )
    .await
    .problem(409, "LAB_CASE_CHANGED");
    assert_eq!(detail(&t, &id).await, changed);

    let fewer = patch(&t, &id, json!({ "revision": 2, "lines": [] }))
        .await
        .ok(200);
    assert_eq!(fewer["lines"], json!([]));
    assert_eq!(fewer["readLines"], case["readLines"]);
    assert_eq!(fewer["summary"]["corrected"], 4);

    let res = get(ACME, &format!("{CASES}/{id}/file"), &t).await;
    assert_eq!(res.status.as_u16(), 200);
    assert_eq!(res.bytes, bytes);
    assert_eq!(res.header("content-type"), "application/pdf");
    assert_eq!(res.header("cache-control"), "private, no-store");
    assert_eq!(res.header("x-content-type-options"), "nosniff");
    assert_eq!(res.header("content-disposition"), "inline");

    // The audit says who and which datum, never its value nor the file.
    let audit: Vec<(String, String)> = sqlx::query_as(
        "SELECT action, COALESCE(before::text, '') || COALESCE(after::text, '') \
         FROM setup_audit_trail WHERE section = 'laboratory' AND target_type = 'case' \
         AND target_key = $1 ORDER BY created_at, id",
    )
    .bind(&id)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    let actions: Vec<&str> = audit.iter().map(|a| a.0.as_str()).collect();
    assert_eq!(actions, ["create", "update", "update"]);
    assert!(audit[1].1.contains("totalAmount"), "{:?}", audit[1]);
    let all: String = audit.iter().map(|a| a.1.clone()).collect();
    for secret in [
        "1210",
        "1300",
        "Ferreter",
        "71234567",
        "secreta",
        "Tornillos",
    ] {
        assert!(!all.contains(secret), "{secret} in {all}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn a_wrong_case_says_where_and_keeps_nothing() {
    let t = start().await;
    let objects = "SELECT count(*) FROM stored_objects";
    let before = count(objects).await;
    let named = ("supplierName", "Acme");
    let line = json!({ "lineNumber": 1, "code": null, "description": null, "quantity": "dos",
        "unit": null, "unitPrice": null, "vatRate": null, "amount": null });
    let mut too_big = file();
    too_big.resize(4 * 1024 * 1024 + 1, b' ');
    let changes = [
        (json!({ "fields": [] }), "/fields/supplierName"),
        (
            json!({ "fields": values(&[("supplierTaxId", "s/n")]) }),
            "/fields/supplierName",
        ),
        (
            json!({ "fields": values(&[named, ("issueDate", "18/06/2026")]) }),
            "/fields/issueDate",
        ),
        (
            json!({ "fields": values(&[named, ("totalAmount", "12,5")]) }),
            "/fields/totalAmount",
        ),
        (
            json!({ "fields": values(&[named, ("documentType", "Ticket")]) }),
            "/fields/documentType",
        ),
        (
            json!({ "fields": values(&[named, ("supplierForeign", "quizá")]) }),
            "/fields/supplierForeign",
        ),
        (
            json!({ "fields": values(&[named, ("lines", "x")]) }),
            "/fields/lines",
        ),
        (
            json!({ "fields": values(&[named, named]) }),
            "/fields/supplierName",
        ),
        (json!({ "lines": [line] }), "/lines/0/quantity"),
        (json!({ "base64": "aG9sYQ==" }), "/base64"),
        (json!({ "base64": "%%%" }), "/base64"),
        (json!({ "base64": b64(&too_big) }), "/base64"),
        (
            json!({ "reading": { "model": " ", "fields": [], "lines": [] } }),
            "/reading",
        ),
        (
            json!({ "reading": { "model": "m", "lines": [],
                "fields": [{ "field": "nope", "value": "1", "confidence": null }] } }),
            "/reading",
        ),
    ];
    for (change, wanted) in changes {
        let mut body = draft(&file(), &[named]);
        for (k, v) in change.as_object().unwrap() {
            body[k] = v.clone();
        }
        let problem = create(&t, body).await.problem(422, "VALIDATION_ERROR");
        assert_eq!(pointer(&problem), wanted, "{problem}");
    }
    assert_eq!(count(objects).await, before);
    assert_eq!(list(&t).await["cases"], json!([]));

    let id = id_of(&created(&t, &[named]).await);
    let kept = detail(&t, &id).await;
    let problem = patch(
        &t,
        &id,
        json!({ "revision": 1, "severe": true,
            "fields": [{ "field": "supplierName", "value": "" }] }),
    )
    .await
    .problem(422, "VALIDATION_ERROR");
    assert_eq!(pointer(&problem), "/fields/supplierName");
    assert_eq!(detail(&t, &id).await, kept);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn the_group_belongs_to_the_supplier() {
    let t = start().await;
    let (first, second) = (valid_cuit(), valid_cuit());
    let a1 = id_of(&created(&t, &[("supplierTaxId", &first), ("documentNumber", "1")]).await);
    let a2 = id_of(
        &created(
            &t,
            &[("supplierTaxId", &dashed(&first)), ("documentNumber", "2")],
        )
        .await,
    );
    let b = id_of(&created(&t, &[("supplierTaxId", &second), ("documentNumber", "3")]).await);
    let all = [a1.as_str(), a2.as_str(), b.as_str()];
    assert_eq!(groups(&t, &all).await, ["improve", "improve", "reserved"]);

    let done = group(&t, &[&a1], "reserved").await;
    assert_eq!(done, json!({ "changed": 1, "alsoChanged": 1 }));
    assert_eq!(groups(&t, &all).await, ["reserved", "reserved", "reserved"]);
    let again = group(&t, &[&a1, &a2], "reserved").await;
    assert_eq!(again, json!({ "changed": 0, "alsoChanged": 0 }));
    let done = group(&t, &[&b, &Uuid::now_v7().to_string()], "improve").await;
    assert_eq!(done, json!({ "changed": 1, "alsoChanged": 0 }));

    // Corrected to the other supplier's CUIT, the case takes that supplier's group.
    let moved = patch(
        &t,
        &a2,
        json!({ "revision": 1, "fields": [{ "field": "supplierTaxId", "value": second }] }),
    )
    .await
    .ok(200);
    assert_eq!(moved["summary"]["group"], "improve");
    assert_eq!(groups(&t, &all).await, ["reserved", "improve", "improve"]);
    assert_eq!(
        count(
            "SELECT count(*) FROM setup_audit_trail WHERE section = 'laboratory' \
             AND action = 'group' AND created_at > now() - interval '1 minute' \
             AND target_key IN (SELECT id::text FROM lab_cases)"
        )
        .await,
        3,
        "one per case that changed"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn the_same_name_with_and_without_cuit_is_one_supplier() {
    let t = start().await;
    let cuit = valid_cuit();
    let tax = format!("tax:{cuit}");
    // Name first: its case moves to the CUIT's supplier, with its group.
    let a = id_of(&created(&t, &[("supplierName", "Ñandú, S.A.")]).await);
    group(&t, &[&a], "reserved").await;
    let b = id_of(
        &created(
            &t,
            &[("supplierTaxId", &cuit), ("supplierName", "NANDU SA")],
        )
        .await,
    );
    assert_eq!(suppliers().await, std::slice::from_ref(&tax));
    assert_eq!(groups(&t, &[&a, &b]).await, ["reserved", "reserved"]);
    // CUIT first: the name alone goes to it.
    let c = id_of(&created(&t, &[("supplierName", "nandu s.a.")]).await);
    assert_eq!(suppliers().await, std::slice::from_ref(&tax));
    assert_eq!(groups(&t, &[&c]).await, ["reserved"]);

    // Another CUIT with the same name is another supplier; the name alone picks always the same.
    let other = valid_cuit();
    created(
        &t,
        &[("supplierTaxId", &other), ("supplierName", "Nandu SA")],
    )
    .await;
    created(&t, &[("supplierName", "Nandu SA")]).await;
    let mut both = vec![tax, format!("tax:{other}")];
    both.sort();
    assert_eq!(suppliers().await, both);

    // A CUIT added to a case that had the name only takes the others with it.
    let d = id_of(&created(&t, &[("supplierName", "Del Oeste")]).await);
    let e = id_of(&created(&t, &[("supplierName", "del oeste.")]).await);
    group(&t, &[&d], "reserved").await;
    let added = valid_cuit();
    patch(
        &t,
        &d,
        json!({ "revision": 1, "fields": [{ "field": "supplierTaxId", "value": added }] }),
    )
    .await
    .ok(200);
    assert_eq!(groups(&t, &[&d, &e]).await, ["reserved", "reserved"]);
    assert!(!suppliers().await.contains(&"name:deloeste".to_string()));
    assert!(suppliers().await.contains(&format!("tax:{added}")));

    // A CUIT corrected to one nobody has, or taken away, leaves the group as it was.
    let fixed = valid_cuit();
    for (revision, cuit) in [(2, json!(fixed)), (3, Value::Null)] {
        patch(
            &t,
            &d,
            json!({ "revision": revision,
                "fields": [{ "field": "supplierTaxId", "value": cuit }] }),
        )
        .await
        .ok(200);
        assert_eq!(groups(&t, &[&d, &e]).await, ["reserved", "reserved"]);
    }
    assert!(suppliers().await.contains(&"name:deloeste".to_string()));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn new_suppliers_keep_two_to_improve_for_three_reserved_counting_invoices() {
    let t = start().await;
    let mut got = Vec::new();
    for n in 0..5 {
        let case = created(&t, &[("supplierName", &format!("Proveedor {n}"))]).await;
        got.push(case["summary"]["group"].as_str().unwrap().to_string());
    }
    assert_eq!(
        got,
        ["improve", "reserved", "reserved", "improve", "reserved"]
    );

    // Two copies of one invoice count as one; each case says how many there are.
    let cuit = valid_cuit();
    let invoice = [
        ("supplierTaxId", cuit.as_str()),
        ("documentType", "Factura"),
        ("letter", "a"),
        ("pointOfSale", "0004"),
        ("documentNumber", "00000077"),
    ];
    let before = list(&t).await;
    let first = created(&t, &invoice).await;
    let mut unpadded = invoice;
    unpadded[4].1 = "77";
    let copy = created(&t, &unpadded).await;
    assert_eq!(copy["summary"]["copies"], 2);
    assert_eq!(detail(&t, &id_of(&first)).await["summary"]["copies"], 2);
    let after = list(&t).await;
    let total = |l: &Value| {
        l["improveInvoices"].as_i64().unwrap() + l["reservedInvoices"].as_i64().unwrap()
    };
    assert_eq!(total(&before), 5);
    assert_eq!(total(&after), 6);
    assert_eq!(after["cases"].as_array().unwrap().len(), 7);
    assert_eq!(after["cases"][0]["id"], id_of(&copy), "newest first");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn the_same_file_is_not_kept_twice_and_a_deleted_case_comes_back() {
    let t = start().await;
    let bytes = file();
    let body = draft(&bytes, &[("supplierName", "Acme")]);
    let id = id_of(&create(&t, body.clone()).await.ok(201));
    let alive = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM stored_objects o JOIN lab_cases c ON c.object_id = o.id \
             WHERE c.id = $1::uuid AND o.deleted_at IS NULL",
        )
        .bind(&id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
    };
    let same = format!(
        "SELECT count(*) FROM stored_objects WHERE deleted_at IS NULL AND sha256 = \
         (SELECT sha256 FROM lab_cases WHERE id = '{id}')"
    );
    create(&t, body.clone())
        .await
        .problem(409, "LAB_CASE_DUPLICATE");
    assert_eq!(count(&same).await, 1);

    let none = Uuid::now_v7().to_string();
    let delete = format!("{CASES}/delete");
    let done = post(&t, &delete, json!({ "ids": [id, none] }))
        .await
        .ok(200);
    assert_eq!(done, json!({ "changed": 1, "alsoChanged": 0 }));
    assert_eq!(list(&t).await["cases"], json!([]));
    assert_eq!(list(&t).await["improveInvoices"], 0);
    let deleted = get(ACME, &format!("{CASES}?deleted=true"), &t)
        .await
        .ok(200);
    assert_eq!(deleted["cases"][0]["id"], id.as_str());
    assert!(deleted["cases"][0]["deletedAt"].is_string());
    assert_eq!(alive().await, 1, "kept to be recovered");
    get(ACME, &format!("{CASES}/{id}"), &t)
        .await
        .problem(404, "NOT_FOUND");
    let done = post(&t, &delete, json!({ "ids": [id] })).await.ok(200);
    assert_eq!(done["changed"], 0);

    let restore = format!("{CASES}/restore");
    // While another case holds the file, the deleted one stays deleted.
    let second = id_of(&create(&t, body).await.ok(201));
    post(&t, &restore, json!({ "ids": [id] }))
        .await
        .problem(409, "LAB_CASE_DUPLICATE");
    post(&t, &delete, json!({ "ids": [second] })).await.ok(200);
    // Both ask to come back: one does, the other is the same file.
    let done = post(&t, &restore, json!({ "ids": [id, second] }))
        .await
        .ok(200);
    assert_eq!(done, json!({ "changed": 1, "alsoChanged": 0 }));
    assert_eq!(list(&t).await["cases"].as_array().unwrap().len(), 1);
    let actions: Vec<String> = sqlx::query_scalar(
        "SELECT action FROM setup_audit_trail WHERE section = 'laboratory' \
         AND target_key = $1 ORDER BY created_at, id",
    )
    .bind(&id)
    .fetch_all(&sql().await)
    .await
    .unwrap();
    assert_eq!(actions, ["create", "delete", "restore"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn a_case_of_one_company_does_not_exist_for_another() {
    let t = start().await;
    let bytes = file();
    let fields = [("supplierName", "Clisa")];
    let id = id_of(&create(&t, draft(&bytes, &fields)).await.ok(201));
    let mine = detail(&t, &id).await;
    let other = user_with(GLOBEX, &[LAB]).await;
    let theirs = get(GLOBEX, CASES, &other).await.ok(200);
    assert_eq!(theirs["cases"], json!([]));
    for path in [format!("{CASES}/{id}"), format!("{CASES}/{id}/file")] {
        get(GLOBEX, &path, &other).await.problem(404, "NOT_FOUND");
    }
    let ask = |method: Method, path: String, body: Value| {
        let other = other.clone();
        async move { raw(method, GLOBEX, &path, Some(&other), Some(body)).await }
    };
    ask(
        Method::PATCH,
        format!("{CASES}/{id}"),
        json!({ "revision": 1, "severe": true }),
    )
    .await
    .problem(404, "NOT_FOUND");
    for (path, body) in [
        ("delete", json!({ "ids": [id] })),
        ("group", json!({ "ids": [id], "group": "reserved" })),
    ] {
        let done = ask(Method::POST, format!("{CASES}/{path}"), body)
            .await
            .ok(200);
        assert_eq!(done, json!({ "changed": 0, "alsoChanged": 0 }), "{path}");
    }
    assert_eq!(detail(&t, &id).await, mine);
    post(&t, &format!("{CASES}/delete"), json!({ "ids": [id] }))
        .await
        .ok(200);
    let done = ask(
        Method::POST,
        format!("{CASES}/restore"),
        json!({ "ids": [id] }),
    )
    .await
    .ok(200);
    assert_eq!(done["changed"], 0);
    let deleted = get(GLOBEX, &format!("{CASES}?deleted=true"), &other)
        .await
        .ok(200);
    assert_eq!(deleted["cases"], json!([]));
    // The same file is another company's to keep.
    ask(Method::POST, CASES.to_string(), draft(&bytes, &fields))
        .await
        .ok(201);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn a_file_as_heavy_as_the_page_allows_is_kept() {
    let t = start().await;
    let mut bytes = file();
    bytes.resize(4 * 1024 * 1024, b' ');
    let case = create(&t, draft(&bytes, &[("supplierName", "Pesado")]))
        .await
        .ok(201);
    let res = get(ACME, &format!("{CASES}/{}/file", id_of(&case)), &t).await;
    assert_eq!(res.status.as_u16(), 200);
    assert_eq!(res.bytes.len(), bytes.len());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn cases_of_a_new_supplier_created_at_once_make_one_supplier() {
    let t = start().await;
    let cuit = valid_cuit();
    let tax = [
        ("supplierTaxId", cuit.as_str()),
        ("supplierName", "A la vez"),
    ];
    let name = [("supplierName", "A la vez")];
    let all = tokio::join!(
        create(&t, draft(&file(), &tax)),
        create(&t, draft(&file(), &name)),
        create(&t, draft(&file(), &tax)),
        create(&t, draft(&file(), &name)),
        create(&t, draft(&file(), &tax)),
        create(&t, draft(&file(), &name)),
    );
    for res in [all.0, all.1, all.2, all.3, all.4, all.5] {
        res.ok(201);
    }
    assert_eq!(suppliers().await, [format!("tax:{cuit}")]);

    let body = draft(&file(), &name);
    let (a, b) = tokio::join!(create(&t, body.clone()), create(&t, body));
    let mut statuses = [a.status.as_u16(), b.status.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [201, 409]);
    assert_eq!(
        count(
            "SELECT count(*) FROM (SELECT sha256 FROM stored_objects WHERE deleted_at IS NULL \
             AND sha256 IN (SELECT sha256 FROM lab_cases) GROUP BY sha256 HAVING count(*) > 1) d"
        )
        .await,
        0
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and MinIO"]
async fn a_company_keeps_up_to_500_live_cases() {
    let t = start().await;
    let gone = id_of(&created(&t, &[("supplierName", "Lleno")]).await);
    post(&t, &format!("{CASES}/delete"), json!({ "ids": [gone] }))
        .await
        .ok(200);
    let id = id_of(&created(&t, &[("supplierName", "Lleno")]).await);
    exec(&format!(
        "INSERT INTO lab_cases (id, tenant_id, object_id, file_name, content_type, size_bytes, \
           sha256, supplier_key, name_key, fields, lines, severe, origin, created_by, updated_by) \
         SELECT gen_random_uuid(), tenant_id, object_id, file_name, content_type, size_bytes, \
           lpad(to_hex(n), 64, '0'), supplier_key, name_key, fields, lines, severe, origin, \
           created_by, updated_by \
         FROM lab_cases, generate_series(1, 499) n WHERE id = '{id}'"
    ))
    .await;
    create(&t, draft(&file(), &[("supplierName", "Uno más")]))
        .await
        .problem(409, "LAB_CASES_FULL");
    post(&t, &format!("{CASES}/restore"), json!({ "ids": [gone] }))
        .await
        .problem(409, "LAB_CASES_FULL");
    assert_eq!(list(&t).await["cases"].as_array().unwrap().len(), 500);
    start().await;
}

/// Somebody who may use the Laboratory and read Arconte's documents, without `except`.
async fn reader(except: &[&str]) -> String {
    let fields: Vec<String> = FIELD_KEYS
        .iter()
        .filter(|f| !except.contains(f))
        .map(|f| format!("arconte_documents.{f}:read"))
        .collect();
    let mut grants = vec![LAB, "app.arconte:visible", "arconte_documents:read"];
    grants.extend(fields.iter().map(String::as_str));
    user_with(ACME, &grants).await
}

/// An uploaded and read document of acme with a fresh supplier CUIT and number.
async fn read_document() -> (String, String, String) {
    let (cuit, number) = (valid_cuit(), fresh_number());
    let marker = format!("{} number={number} cuit={cuit} ", token("casedoc-"));
    let (admin_token, id, _) = upload_one(&marker).await;
    wait_read(ACME, &admin_token, &id).await;
    (id, cuit, number)
}

async fn set_status(id: &str, status: &str) {
    exec(&format!(
        "UPDATE arconte_documents SET status = '{status}' WHERE id = '{id}'"
    ))
    .await;
}

/// Everything of the document that bringing it could touch.
async fn snapshot(id: &str) -> String {
    sqlx::query_scalar(
        "SELECT d::text || COALESCE((SELECT string_agg(l::text, ';' ORDER BY l.line_number) \
           FROM arconte_document_lines l WHERE l.document_id = d.id), '') || \
           (SELECT count(*) FROM arconte_readings r WHERE r.document_id = d.id)::text \
         FROM arconte_documents d WHERE d.id = $1::uuid",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_case_from_a_document_has_its_final_values_and_its_first_reading() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let t = start().await;
    let (doc, cuit, number) = read_document().await;
    let admin_token = admin(ACME).await;
    raw(
        Method::PATCH,
        ACME,
        &doc_path(&doc),
        Some(&admin_token),
        Some(json!({ "totalAmount": "1300.00" })),
    )
    .await
    .ok(200);
    let (waiting, _, _) = read_document().await;
    let (fileless, _, _) = read_document().await;
    exec(&format!(
        "UPDATE arconte_documents SET storage_key = NULL, status = 'approved' WHERE id = '{fileless}'"
    ))
    .await;
    set_status(&waiting, "review").await;
    set_status(&doc, "exported").await;
    let before = snapshot(&doc).await;
    let who = reader(&[]).await;

    let candidates = |q: String| {
        let who = who.clone();
        async move {
            let found = get(ACME, &format!("{CASES}/documents?q={q}"), &who)
                .await
                .ok(200);
            found["documents"].as_array().unwrap().clone()
        }
    };
    let found = candidates(number.clone()).await;
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["id"], doc.as_str());
    assert_eq!(found[0]["totalAmount"], "1300.00");
    assert!(candidates("no-such-thing".into()).await.is_empty());

    let none = Uuid::now_v7().to_string();
    let from = format!("{CASES}/from-documents");
    let ids = json!({ "documentIds": [doc, waiting, fileless, none], "severe": true });
    let done = post(&who, &from, ids.clone()).await.ok(200);
    assert_eq!(done["created"], 1, "{done}");
    let skipped = done["skipped"].as_array().unwrap();
    let of = |id: &str| {
        let skip = skipped.iter().find(|s| s["documentId"] == id).unwrap();
        skip["reason"].as_str().unwrap().to_string()
    };
    assert_eq!(skipped.len(), 3);
    assert!(of(&waiting).contains("aprobado"), "{}", of(&waiting));
    assert!(of(&fileless).contains("archivo"), "{}", of(&fileless));
    assert!(of(&none).contains("No se encontró"), "{}", of(&none));
    assert_eq!(snapshot(&doc).await, before, "the document is not touched");
    assert!(candidates(number).await.is_empty(), "already a case");

    let id = list(&t).await["cases"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let case = detail(&t, &id).await;
    assert_eq!(case["summary"]["origin"], "document");
    assert_eq!(case["summary"]["severe"], true);
    assert_eq!(case["summary"]["supplierTaxId"], dashed(&cuit).as_str());
    assert_eq!(value(&case, "totalAmount"), "1300.00");
    assert_eq!(case["readModel"], "read/good");
    let read = case["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["field"] == "totalAmount")
        .unwrap();
    assert_eq!(read["read"], "1210.00", "what the model read");
    assert_eq!(case["summary"]["corrected"], 1, "{case}");
    assert_eq!(case["lines"].as_array().unwrap().len(), 2);
    assert_eq!(case["readLines"].as_array().unwrap().len(), 2);

    let done = post(
        &who,
        &from,
        json!({ "documentIds": [doc], "severe": false }),
    )
    .await
    .ok(200);
    assert_eq!(done["created"], 0);
    assert!(
        done["skipped"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("Ya ")
    );
    for (ids, _) in [(Vec::new(), 0), (vec![doc.clone(); 21], 21)] {
        let problem = post(&who, &from, json!({ "documentIds": ids, "severe": false }))
            .await
            .problem(422, "VALIDATION_ERROR");
        assert_eq!(pointer(&problem), "/documentIds");
    }
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn bringing_a_document_asks_to_read_it_whole() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let lab_only = start().await;
    let (doc, _, _) = read_document().await;
    set_status(&doc, "approved").await;
    let from = format!("{CASES}/from-documents");
    let candidates = format!("{CASES}/documents");
    let body = json!({ "documentIds": [doc], "severe": false });
    let no_total = reader(&["totalAmount"]).await;
    for (token, code) in [(&lab_only, "FORBIDDEN"), (&no_total, "FIELD_PERMISSION")] {
        post(token, &from, body.clone()).await.problem(403, code);
        get(ACME, &candidates, token).await.problem(403, code);
    }
    assert_eq!(list(&lab_only).await["cases"], json!([]));
    reset_settings().await;
}
