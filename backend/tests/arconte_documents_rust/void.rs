//! An exported document is voided, never deleted (arconte-amounts-documents S7-S9).

use super::*;

const NOT_DELETABLE: &str = "El documento ya fue exportado y no se puede eliminar. Anulalo.";
const ONLY_EXPORTED: &str = "Solo se puede anular un documento exportado.";
const VOID_GRANTS: [&str; 3] = [
    "app.arconte:visible",
    "arconte_documents:read",
    "tool.arconte_void:execute",
];

fn void_path(id: Uuid) -> String {
    format!("{}/void", doc_path(id))
}

/// Everything a refused action must leave as it was.
async fn row_of(id: Uuid) -> Value {
    sqlx::query_scalar("SELECT to_jsonb(d) FROM arconte_documents d WHERE id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

async fn audit_of(id: Uuid) -> Vec<(Uuid, String, Option<Value>, Option<Value>)> {
    sqlx::query_as(
        "SELECT actor_id, action, before, after FROM setup_audit_trail \
         WHERE target_type = 'arconte_document' AND target_key = $1 AND action = 'void_document'",
    )
    .bind(id.to_string())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn void(token: &str, id: Uuid, reason: &str) -> Raw {
    post(ACME, &void_path(id), token, Some(json!({"reason": reason}))).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn deleting_an_exported_document_is_refused_and_the_other_states_are_deleted() {
    let t = admin(ACME).await;
    let (exported, _) = insert_doc(ACME, &Seed::new("exported")).await;
    let before = row_of(exported).await;
    raw(Method::DELETE, ACME, &doc_path(exported), Some(&t), None)
        .await
        .problem(409, "ARCONTE_INVALID_STATE", Some(NOT_DELETABLE));
    assert_eq!(row_of(exported).await, before, "nothing changed");

    for status in ["processing", "review", "validated", "approved", "error"] {
        let (id, _) = insert_doc(ACME, &Seed::new(status)).await;
        let res = raw(Method::DELETE, ACME, &doc_path(id), Some(&t), None).await;
        assert_eq!(res.status, 204, "{status}: {}", res.text());
        assert!(!row_of(id).await["deleted_at"].is_null(), "{status}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn voiding_keeps_the_document_with_who_when_and_why_and_audits_it() {
    let voider = user_with(ACME, &VOID_GRANTS).await;
    let (id, code) = insert_doc(ACME, &Seed::new("exported")).await;

    let body = void(&voider, id, "  Se cargó dos veces \n").await.ok(200);
    assert_eq!(body["status"], "voided");
    assert_eq!(body["voidReason"], "Se cargó dos veces");
    assert_eq!(body["voidedBy"], sub(&voider).to_string());
    assert_eq!(body["voidedByName"], "Arc");
    assert!(body["voidedAt"].as_str().unwrap().ends_with('Z'), "{body}");
    assert_eq!(body["code"], code);
    assert_eq!(body["totalAmount"], "1210.50", "the document is kept");

    let opened = get(ACME, &doc_path(id), &voider).await.ok(200);
    assert_eq!(opened["voidReason"], "Se cargó dos veces");
    assert_eq!(opened["voidedByName"], "Arc");

    let audit = audit_of(id).await;
    assert_eq!(audit.len(), 1);
    let (actor, _, before, after) = audit[0].clone();
    assert_eq!(actor, sub(&voider));
    assert_eq!(before.unwrap(), json!({"status": "exported"}));
    assert_eq!(
        after.unwrap(),
        json!({"status": "voided", "reason": "Se cargó dos veces"})
    );

    let longest = "ñ".repeat(500);
    let (id, _) = insert_doc(ACME, &Seed::new("exported")).await;
    assert_eq!(
        void(&voider, id, &format!(" {longest} ")).await.ok(200)["voidReason"],
        longest
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_empty_blank_or_501_character_reason_is_refused() {
    let voider = user_with(ACME, &VOID_GRANTS).await;
    let (id, _) = insert_doc(ACME, &Seed::new("exported")).await;
    let before = row_of(id).await;
    for body in [
        json!({"reason": ""}),
        json!({"reason": "   \n\t "}),
        json!({"reason": "a".repeat(501)}),
        json!({"reason": null}),
        json!({"reason": 7}),
        json!({}),
        json!({"reason": "bien", "extra": 1}),
    ] {
        let res = post(ACME, &void_path(id), &voider, Some(body.clone())).await;
        res.problem(400, "VALIDATION_ERROR", None);
        assert_eq!(row_of(id).await, before, "{body}");
    }
    assert!(audit_of(id).await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn voiding_needs_its_own_grant() {
    // Every other Arconte grant, delete included.
    let other = user_with(ACME, &ALL_GRANTS).await;
    let (id, _) = insert_doc(ACME, &Seed::new("exported")).await;
    let before = row_of(id).await;
    void(&other, id, "No corresponde")
        .await
        .problem(403, "FORBIDDEN", None);
    assert_eq!(row_of(id).await, before);
    assert!(audit_of(id).await.is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn only_an_exported_document_is_voided_and_only_once() {
    let voider = user_with(ACME, &VOID_GRANTS).await;
    for status in ["processing", "review", "validated", "approved", "error"] {
        let (id, _) = insert_doc(ACME, &Seed::new(status)).await;
        let before = row_of(id).await;
        void(&voider, id, "No corresponde").await.problem(
            409,
            "ARCONTE_INVALID_STATE",
            Some(ONLY_EXPORTED),
        );
        assert_eq!(row_of(id).await, before, "{status}");
        assert!(audit_of(id).await.is_empty(), "{status}");
    }

    let (id, _) = insert_doc(ACME, &Seed::new("exported")).await;
    void(&voider, id, "Primera").await.ok(200);
    let before = row_of(id).await;
    void(&voider, id, "Segunda")
        .await
        .problem(409, "ARCONTE_INVALID_STATE", Some(ONLY_EXPORTED));
    assert_eq!(row_of(id).await, before);
    assert_eq!(audit_of(id).await.len(), 1);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn another_tenant_cannot_void_or_see_the_document() {
    let (id, _) = insert_doc(ACME, &Seed::new("exported")).await;
    let before = row_of(id).await;
    let globex = admin(GLOBEX).await;
    let stranger = user_with(GLOBEX, &VOID_GRANTS).await;
    for token in [&globex, &stranger] {
        let res = post(GLOBEX, &void_path(id), token, Some(json!({"reason": "x"}))).await;
        assert!(matches!(res.status.as_u16(), 403 | 404), "{}", res.text());
    }
    post(
        GLOBEX,
        &void_path(id),
        &stranger,
        Some(json!({"reason": "x"})),
    )
    .await
    .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND", None);
    assert_eq!(row_of(id).await, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_voided_document_is_final() {
    let t = admin(ACME).await;
    let voider = user_with(ACME, &VOID_GRANTS).await;
    let (id, _) = insert_doc(ACME, &Seed::new("exported")).await;
    void(&voider, id, "Anulada por el proveedor").await.ok(200);
    let before = row_of(id).await;

    patch(ACME, &doc_path(id), &t, json!({"supplierName": "Otro SA"}))
        .await
        .problem(
            409,
            "ARCONTE_INVALID_STATE",
            Some("El documento está anulado y no se puede modificar."),
        );
    post(ACME, &format!("{}/approve", doc_path(id)), &t, None)
        .await
        .problem(409, "ARCONTE_INVALID_STATE", None);
    post(ACME, &format!("{}/reprocess", doc_path(id)), &t, None)
        .await
        .problem(409, "ARCONTE_INVALID_STATE", None);
    raw(Method::DELETE, ACME, &doc_path(id), Some(&t), None)
        .await
        .problem(
            409,
            "ARCONTE_INVALID_STATE",
            Some("El documento está anulado y no se puede eliminar."),
        );
    let export = format!("{API}/documents/export");
    post(
        ACME,
        &export,
        &t,
        Some(json!({"format": "csv", "ids": [id]})),
    )
    .await
    .problem(409, "ARCONTE_NOTHING_TO_EXPORT", None);
    assert_eq!(row_of(id).await, before);

    // Asked together with an exportable one, only that one leaves.
    let (other, other_code) = insert_doc(ACME, &Seed::new("approved")).await;
    let res = post(
        ACME,
        &export,
        &t,
        Some(json!({"format": "csv", "ids": [id, other]})),
    )
    .await;
    assert_eq!(res.status, 200, "{}", res.text());
    let file = res.text();
    assert!(file.contains(&other_code), "{file}");
    assert!(!file.contains(before["code"].as_str().unwrap()), "{file}");
    assert_eq!(row_of(id).await, before);
    assert_eq!(status_of(other).await, "exported");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_voided_document_counts_in_no_total_of_the_screens() {
    let t = admin(ACME).await;
    let insights = || async {
        get(ACME, &format!("{API}/insights?days=30"), &t)
            .await
            .ok(200)
    };
    let supplier = token("Anulable ");
    let summary = || async {
        get(
            ACME,
            &format!("{API}/documents?days=30&q={}", supplier.replace(' ', "%20")),
            &t,
        )
        .await
        .ok(200)
    };
    let before = insights().await;
    let mut seed = Seed::new("exported").supplier(&supplier);
    seed.alert_count = 1;
    let (id, _) = insert_doc(ACME, &seed).await;
    insert_line(id, 1, None, &supplier, "1", None, "1000", "1000").await;
    let lines_of_it = || async {
        get(ACME, &format!("{API}/purchase-prices?days=365"), &t)
            .await
            .ok(200)["lines"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|l| l["documentId"] == id.to_string())
            .count()
    };
    assert_eq!(lines_of_it().await, 1);
    let with = insights().await;
    assert_ne!(with["totals"], before["totals"]);

    void(&t, id, "Mal cargada").await.ok(200);

    let after = insights().await;
    // `read`, `waiting` and `failed` are left out: reading jobs of earlier tests move them while
    // this one runs, and they only count statuses a voided document does not have.
    for key in [
        "received",
        "untouched",
        "withAlerts",
        "totals",
        "amountProcessed",
        "topSuppliers",
        "series",
        "bySource",
    ] {
        assert_eq!(after[key], before[key], "{key}");
    }
    let by_status = after["byStatus"].as_array().unwrap();
    assert!(by_status.iter().all(|s| s["key"] != "voided"));
    assert_eq!(lines_of_it().await, 0);
    let listed = summary().await;
    assert_eq!(listed["total"], 1, "it is still listed");
    assert_eq!(listed["counts"]["byStatus"]["voided"], 1);
    assert_eq!(listed["counts"]["byStatus"]["exported"], 0);
    let filtered = get(ACME, &format!("{API}/documents?days=30&status=voided"), &t)
        .await
        .ok(200);
    assert!(
        filtered["documents"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["id"] == id.to_string())
    );
}

/// Voiding the wrong load of an invoice frees the right one.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_voided_document_does_not_make_another_a_duplicate() {
    let t = admin(ACME).await;
    let seed = Seed::new("review");
    let (first, first_code) = insert_doc(ACME, &seed).await;
    let fix = json!({"supplierTaxId": "30-71234567-1"});
    patch(ACME, &doc_path(first), &t, fix.clone()).await.ok(200);
    post(ACME, &format!("{}/approve", doc_path(first)), &t, None)
        .await
        .ok(200);
    post(
        ACME,
        &format!("{API}/documents/export"),
        &t,
        Some(json!({"format": "csv", "ids": [first]})),
    )
    .await
    .ok_status(200);

    let mut again = Seed::new("review");
    again.number = seed.number.clone();
    let (second, _) = insert_doc(ACME, &again).await;
    let duplicate = |doc: &Value| {
        doc["validation"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["code"] == "DUPLICATE")
            .unwrap()
            .clone()
    };
    let blocked = patch(ACME, &doc_path(second), &t, fix).await.ok(200);
    assert_eq!(duplicate(&blocked)["severity"], "ERROR");
    assert!(
        duplicate(&blocked)["message"]
            .as_str()
            .unwrap()
            .contains(&first_code),
        "{blocked}"
    );

    let exported = get(ACME, &doc_path(first), &t).await.ok(200);
    let other = &blocked["duplicateOf"];
    assert_eq!(other["id"], first.to_string(), "{blocked}");
    assert_eq!(other["code"], first_code);
    assert_eq!(other["status"], "exported");
    for field in [
        "supplierName",
        "documentType",
        "documentNumber",
        "totalAmount",
    ] {
        assert!(other[field].is_string(), "{field}: {blocked}");
        assert_eq!(other[field], exported[field], "{field}");
    }
    // A check stored before this answer existed still names the other one.
    sqlx::query("UPDATE arconte_documents SET validation = $2::text::jsonb WHERE id = $1")
        .bind(second)
        .bind(json!([{"code": "DUPLICATE", "severity": "ERROR", "message": "viejo"}]).to_string())
        .execute(&sql().await)
        .await
        .unwrap();
    let old = get(ACME, &doc_path(second), &t).await.ok(200);
    assert_eq!(old["duplicateOf"]["code"], first_code, "{old}");

    // Who may not read the supplier or the total is not told them.
    let blind = user_with_exact(
        ACME,
        &[
            "app.arconte:visible",
            "arconte_documents:read",
            "arconte_documents.supplierTaxId:read",
            "arconte_documents.documentType:read",
            "arconte_documents.pointOfSale:read",
            "arconte_documents.documentNumber:read",
        ],
    )
    .await;
    let seen = get(ACME, &doc_path(second), &blind).await.ok(200);
    assert_eq!(seen["duplicateOf"]["code"], first_code, "{seen}");
    assert_eq!(
        seen["duplicateOf"]["documentNumber"],
        blocked["documentNumber"]
    );
    for field in ["supplierName", "totalAmount", "currency"] {
        assert!(seen["duplicateOf"].get(field).is_none(), "{field}: {seen}");
    }

    // Without every field the check quotes there is no check, and nothing about the other one.
    let number_only = user_with_exact(
        ACME,
        &[
            "app.arconte:visible",
            "arconte_documents:read",
            "arconte_documents.documentNumber:read",
        ],
    )
    .await;
    let nothing = get(ACME, &doc_path(second), &number_only).await.ok(200);
    assert!(nothing.get("duplicateOf").is_none(), "{nothing}");

    void(&t, first, "Estaba mal").await.ok(200);

    let freed = get(ACME, &doc_path(second), &t).await.ok(200);
    assert_eq!(duplicate(&freed)["severity"], "OK", "{freed}");
    assert!(freed.get("duplicateOf").is_none(), "{freed}");
    // An edit recomputes and still finds no twin.
    let edited = patch(
        ACME,
        &doc_path(second),
        &t,
        json!({"paymentTerms": "30 días"}),
    )
    .await
    .ok(200);
    assert_eq!(duplicate(&edited)["severity"], "OK", "{edited}");
    post(ACME, &format!("{}/approve", doc_path(second)), &t, None)
        .await
        .ok(200);
}

/// The row is locked before deciding: both actions wait for the writer in front and act on what
/// it left.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn voiding_and_exporting_at_once_decide_on_the_locked_row() {
    let t = admin(ACME).await;
    let pool = sql().await;
    // Only who waits for this test's own transaction: other suites hold locks of their own.
    let waiters = |holder: i32| async move {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
        )
        .bind(holder)
        .fetch_one(&sql().await)
        .await
        .unwrap()
    };

    // A void in front of a re-export: the export does not bring the document back.
    let (id, _) = insert_doc(ACME, &Seed::new("exported")).await;
    let mut front = pool.begin().await.unwrap();
    let holder: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *front)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE arconte_documents SET status = 'voided', voided_at = now(), voided_by = $2, \
           void_reason = 'antes' WHERE id = $1",
    )
    .bind(id)
    .bind(sub(&t))
    .execute(&mut *front)
    .await
    .unwrap();
    let export = {
        let t = t.clone();
        tokio::spawn(async move {
            post(
                ACME,
                &format!("{API}/documents/export"),
                &t,
                Some(json!({"format": "csv", "ids": [id]})),
            )
            .await
        })
    };
    while waiters(holder).await == 0 && !export.is_finished() {
        tokio::task::yield_now().await;
    }
    front.commit().await.unwrap();
    export
        .await
        .unwrap()
        .problem(409, "ARCONTE_INVALID_STATE", None);
    assert_eq!(status_of(id).await, "voided");

    // A writer in front of a void: the void reads the state it left, not the one before.
    let (id, _) = insert_doc(ACME, &Seed::new("exported")).await;
    let mut front = pool.begin().await.unwrap();
    let holder: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *front)
        .await
        .unwrap();
    sqlx::query("UPDATE arconte_documents SET deleted_at = now() WHERE id = $1")
        .bind(id)
        .execute(&mut *front)
        .await
        .unwrap();
    let voiding = {
        let t = t.clone();
        tokio::spawn(async move { void(&t, id, "tarde").await })
    };
    while waiters(holder).await == 0 && !voiding.is_finished() {
        tokio::task::yield_now().await;
    }
    front.commit().await.unwrap();
    voiding
        .await
        .unwrap()
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND", None);
    assert_eq!(status_of(id).await, "exported");
    assert!(audit_of(id).await.is_empty());
}
