//! Status rules (approve, edit, reprocess, delete) and what an edit records.

use super::*;

const ALL: [&str; 6] = [
    "processing",
    "review",
    "validated",
    "approved",
    "exported",
    "error",
];

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn approve_only_from_review_or_validated() {
    let t = admin(ACME).await;
    let me = sub(&t);
    for status in ALL {
        let (id, _) = insert_doc(ACME, &Seed::new(status)).await;
        let res = post(ACME, &format!("{}/approve", doc_path(id)), &t, None).await;
        if matches!(status, "review" | "validated") {
            let body = res.ok(200);
            assert_eq!(body["status"], "approved");
            assert_eq!(body["humanTouched"], true);
            assert_eq!(body["approvedBy"], me.to_string());
            assert!(body["approvedAt"].as_str().unwrap().ends_with('Z'));
            assert_eq!(status_of(id).await, "approved");
        } else {
            res.problem(
                409,
                "ARCONTE_INVALID_STATE",
                Some("Solo se puede aprobar un documento en Revisión o Validado."),
            );
            assert_eq!(
                status_of(id).await,
                status,
                "a refused approval changes nothing"
            );
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn approving_needs_the_approve_tool_and_a_malformed_id_is_a_404() {
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    // Reads the document but lacks `tool.arconte_approve:execute`.
    let reader = user_with(ACME, &["app.arconte:visible", "arconte_documents:read"]).await;
    post(ACME, &format!("{}/approve", doc_path(id)), &reader, None)
        .await
        .problem(403, "FORBIDDEN", None);
    assert_eq!(
        status_of(id).await,
        "review",
        "a refused approval changes nothing"
    );

    // With the tool, a malformed id is not a document.
    let approver = user_with(
        ACME,
        &[
            "app.arconte:visible",
            "arconte_documents:read",
            "tool.arconte_approve:execute",
        ],
    )
    .await;
    let res = post(
        ACME,
        &format!("{API}/documents/not-a-uuid/approve"),
        &approver,
        None,
    )
    .await;
    assert_eq!(res.status, 404, "{}", res.text());
    assert_eq!(status_of(id).await, "review");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_validation_error_blocks_the_approval_but_a_warning_does_not() {
    let t = admin(ACME).await;
    let mut seed = Seed::new("review");
    seed.validation = json!([
        {"code": "CAE", "severity": "WARN", "message": "CAE por vencer"},
        {"code": "TOTALS", "severity": "ERROR", "message": "El total no cierra"},
    ]);
    let (blocked, _) = insert_doc(ACME, &seed).await;
    post(ACME, &format!("{}/approve", doc_path(blocked)), &t, None).await.problem(
        409,
        "ARCONTE_VALIDATION_ERRORS",
        Some("El documento tiene errores de validación sin resolver: corregilos antes de aprobar."),
    );
    assert_eq!(status_of(blocked).await, "review");

    let mut seed = Seed::new("validated");
    seed.validation =
        json!([{"code": "CAE", "severity": "WARN"}, {"code": "CUIT", "severity": "OK"}]);
    let (fine, _) = insert_doc(ACME, &seed).await;
    post(ACME, &format!("{}/approve", doc_path(fine)), &t, None)
        .await
        .ok(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn edits_are_allowed_in_review_validated_and_error_only() {
    let t = admin(ACME).await;
    for status in ALL {
        let (id, _) = insert_doc(ACME, &Seed::new(status)).await;
        let res = patch(ACME, &doc_path(id), &t, json!({"supplierName": "Nuevo SA"})).await;
        if matches!(status, "review" | "validated" | "error") {
            assert_eq!(res.ok(200)["supplierName"], "Nuevo SA");
        } else {
            let detail = match status {
                "approved" => "El documento está aprobado y no se puede modificar.",
                "exported" => "El documento ya fue exportado y no se puede modificar.",
                _ => "El documento todavía se está procesando y no se puede modificar.",
            };
            res.problem(409, "ARCONTE_INVALID_STATE", Some(detail));
            let kept = get(ACME, &doc_path(id), &t).await.ok(200);
            assert_ne!(kept["supplierName"], "Nuevo SA");
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_edit_records_the_corrected_fields_and_certain_confidence() {
    let t = admin(ACME).await;
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Original SRL")).await;
    sqlx::query("UPDATE arconte_documents SET field_confidence = '{\"totalAmount\": 62.5, \"cae\": 90}' WHERE id = $1")
        .bind(id)
        .execute(&sql().await)
        .await
        .unwrap();

    // Same values as stored: nothing is corrected and nobody "touched" the document.
    let same = patch(
        ACME,
        &doc_path(id),
        &t,
        json!({"supplierName": "Original SRL", "totalAmount": "1210.5", "letter": "a"}),
    )
    .await
    .ok(200);
    assert_eq!(same["correctedFields"], json!([]));
    assert_eq!(same["humanTouched"], false);
    assert_eq!(same["totalAmount"], "1210.50");

    let doc = patch(
        ACME,
        &doc_path(id),
        &t,
        json!({"supplierName": "Corregido SA", "totalAmount": 1300.25, "cae": null, "documentType": "NotaCredito"}),
    )
    .await
    .ok(200);
    assert_eq!(doc["supplierName"], "Corregido SA");
    assert_eq!(doc["totalAmount"], "1300.25");
    assert_eq!(doc["cae"], Value::Null);
    assert_eq!(doc["documentType"], "NotaCredito");
    assert_eq!(doc["humanTouched"], true);
    let mut corrected: Vec<&str> = doc["correctedFields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    corrected.sort();
    assert_eq!(
        corrected,
        ["cae", "documentType", "supplierName", "totalAmount"]
    );
    // A person's value is certain; a cleared one has no confidence.
    assert_eq!(doc["fieldConfidence"]["totalAmount"], 100);
    assert_eq!(doc["fieldConfidence"]["supplierName"], 100);
    assert!(doc["fieldConfidence"].get("cae").is_none());

    // A later edit adds to the list (no duplicates).
    let again = patch(
        ACME,
        &doc_path(id),
        &t,
        json!({"supplierName": "Otro SA", "dueDate": "2026-08-01"}),
    )
    .await
    .ok(200);
    assert_eq!(again["correctedFields"].as_array().unwrap().len(), 5);
    assert_eq!(again["dueDate"], "2026-08-01");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn lines_are_replaced_as_a_numbered_set() {
    let t = admin(ACME).await;
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    insert_line(id, 1, Some("OLD"), "Viejo", "1", None, "1", "1").await;
    let doc = patch(
        ACME,
        &doc_path(id),
        &t,
        json!({"lines": [
            {"code": "A-1", "description": "Tornillo", "quantity": "10", "unit": "u", "unitPrice": 100.5, "vatRate": 21, "amount": "1005.00"},
            {"description": "Tuerca", "quantity": 2.5}
        ]}),
    )
    .await
    .ok(200);
    assert_eq!(doc["humanTouched"], true);
    let lines = doc["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["lineNumber"], 1);
    assert_eq!(lines[0]["code"], "A-1");
    assert_eq!(lines[0]["quantity"], "10.0000");
    assert_eq!(lines[0]["unitPrice"], "100.5000");
    assert_eq!(lines[0]["vatRate"], "21.00");
    assert_eq!(lines[0]["amount"], "1005.00");
    assert_eq!(lines[1]["lineNumber"], 2);
    assert_eq!(lines[1]["quantity"], "2.5000");
    assert_eq!(lines[1]["code"], Value::Null);

    let cleared = patch(ACME, &doc_path(id), &t, json!({"lines": []}))
        .await
        .ok(200);
    assert_eq!(cleared["lines"], json!([]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_lines_only_edit_records_lines_in_corrected_fields() {
    let t = admin(ACME).await;
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    assert_eq!(
        get(ACME, &doc_path(id), &t).await.ok(200)["correctedFields"],
        json!([])
    );
    let lines = json!({"lines": [{"description": "Tornillo", "quantity": 1}]});
    let doc = patch(ACME, &doc_path(id), &t, lines.clone()).await.ok(200);
    assert_eq!(doc["humanTouched"], true);
    assert_eq!(doc["correctedFields"], json!(["lines"]));
    // Editing the lines again, or a field after, keeps a single "lines" entry.
    let doc = patch(ACME, &doc_path(id), &t, lines).await.ok(200);
    assert_eq!(doc["correctedFields"], json!(["lines"]));
    let doc = patch(ACME, &doc_path(id), &t, json!({"supplierName": "Nuevo SA"}))
        .await
        .ok(200);
    assert_eq!(doc["correctedFields"], json!(["lines", "supplierName"]));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_bad_edit_is_a_400_that_changes_nothing() {
    let t = admin(ACME).await;
    let (id, _) = insert_doc(ACME, &Seed::new("review").supplier("Intacto SA")).await;
    let res = patch(
        ACME,
        &doc_path(id),
        &t,
        json!({
            "supplierName": "Cambiado", "issueDate": "18/06/2026", "totalAmount": "12,5",
            "documentType": "Ticket", "letter": "ABC", "status": "approved",
            "lines": [{"quantity": "x"}, {"color": 1}]
        }),
    )
    .await;
    let body = res.problem(400, "VALIDATION_ERROR", None);
    let mut pointers: Vec<&str> = body["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["pointer"].as_str().unwrap())
        .collect();
    pointers.sort();
    assert_eq!(
        pointers,
        [
            "/documentType",
            "/issueDate",
            "/letter",
            "/lines/0/quantity",
            "/lines/1/color",
            "/status",
            "/totalAmount"
        ]
    );
    let kept = get(ACME, &doc_path(id), &t).await.ok(200);
    assert_eq!(kept["supplierName"], "Intacto SA");
    assert_eq!(kept["humanTouched"], false);
    assert_eq!(kept["status"], "review");
    // An id that is not a UUID cannot exist.
    get(ACME, &format!("{API}/documents/nope"), &t)
        .await
        .problem(404, "ARCONTE_DOCUMENT_NOT_FOUND", None);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn reprocess_goes_back_to_processing_from_review_validated_or_error() {
    let t = admin(ACME).await;
    for status in ALL {
        let (id, _) = insert_doc(ACME, &Seed::new(status)).await;
        sqlx::query("UPDATE arconte_documents SET error_message = 'falló' WHERE id = $1")
            .bind(id)
            .execute(&sql().await)
            .await
            .unwrap();
        let res = post(ACME, &format!("{}/reprocess", doc_path(id)), &t, None).await;
        if matches!(status, "review" | "validated" | "error") {
            let body = res.ok(200);
            assert_eq!(body["status"], "processing");
            assert_eq!(body["errorMessage"], Value::Null);
        } else {
            res.problem(
                409,
                "ARCONTE_INVALID_STATE",
                Some("Solo se puede volver a procesar un documento en Revisión, Validado o Error."),
            );
            assert_eq!(status_of(id).await, status);
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_document_stuck_in_processing_for_over_ten_minutes_can_be_reprocessed() {
    let t = admin(ACME).await;
    let (id, _) = insert_doc(ACME, &Seed::new("processing")).await;
    let age = |minutes: i32| {
        let pool_id = id;
        async move {
            sqlx::query(
                "UPDATE arconte_documents SET updated_at = clock_timestamp() - make_interval(mins => $2) \
                 WHERE id = $1",
            )
            .bind(pool_id)
            .bind(minutes)
            .execute(&sql().await)
            .await
            .unwrap();
        }
    };
    // 9 minutes: the reading may still be running, so it is not accepted.
    age(9).await;
    post(ACME, &format!("{}/reprocess", doc_path(id)), &t, None)
        .await
        .problem(
            409,
            "ARCONTE_INVALID_STATE",
            Some("Solo se puede volver a procesar un documento en Revisión, Validado o Error."),
        );
    assert_eq!(status_of(id).await, "processing");
    // 11 minutes: its job is gone; the document goes through the reading again.
    age(11).await;
    let body = post(ACME, &format!("{}/reprocess", doc_path(id)), &t, None)
        .await
        .ok(200);
    assert_eq!(body["status"], "processing");
    let queued: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM jobs WHERE queue = 'arconte.read' AND payload->>'documentId' = $1",
    )
    .bind(id.to_string())
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(queued, 1, "the reprocess enqueued the reading");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_edit_recomputes_the_validation_but_keeps_the_reread_note() {
    let t = admin(ACME).await;
    let mut seed = Seed::new("validated");
    seed.validation = json!([
        {"code": "REREAD", "severity": "WARN", "message": "Relectura con x/y. Difieren: total."},
        {"code": "TOTALS", "severity": "ERROR", "message": "viejo"},
    ]);
    let (id, _) = insert_doc(ACME, &seed).await;
    let doc = patch(ACME, &doc_path(id), &t, json!({"supplierName": "Otro SA"}))
        .await
        .ok(200);
    let checks = doc["validation"].as_array().unwrap();
    // The note of the second reading stays first; the stale TOTALS error is replaced by the
    // check on the stored amounts (1000 + 0 + 210 + 0.50 = 1210.50: it adds up).
    assert_eq!(checks[0]["code"], "REREAD");
    assert_eq!(checks[0]["message"], "Relectura con x/y. Difieren: total.");
    let totals = checks.iter().find(|c| c["code"] == "TOTALS").unwrap();
    assert_eq!(totals["severity"], "OK", "{totals}");
    assert_eq!(checks.iter().filter(|c| c["code"] == "TOTALS").count(), 1);
    // The seeded CUIT (30-71234567-8) has a wrong check digit: an error now, so it is in review.
    let cuit = checks
        .iter()
        .find(|c| c["code"] == "SUPPLIER_TAX_ID")
        .unwrap();
    assert_eq!(cuit["severity"], "ERROR");
    assert_eq!(doc["status"], "review");
    // An edit that changes nothing recomputes nothing: the stored checks stay as they are.
    let again = patch(ACME, &doc_path(id), &t, json!({"supplierName": "Otro SA"}))
        .await
        .ok(200);
    assert_eq!(again["validation"], doc["validation"]);
    // An entry written without a message still shows (empty).
    sqlx::query("UPDATE arconte_documents SET validation = '[{\"code\":\"CAE\",\"severity\":\"WARN\"}]' WHERE id = $1")
        .bind(id)
        .execute(&sql().await)
        .await
        .unwrap();
    let shown = get(ACME, &doc_path(id), &t).await.ok(200);
    assert_eq!(
        shown["validation"],
        json!([{"code": "CAE", "severity": "WARN", "message": ""}])
    );
}

/// `setup_audit_trail` rows (action, before, after) about one document.
async fn approval_audit(id: Uuid) -> Vec<(String, String, Option<Value>, Option<Value>)> {
    sqlx::query_as(
        "SELECT action, section, before, after FROM setup_audit_trail \
         WHERE target_type = 'arconte_document' AND target_key = $1 ORDER BY created_at",
    )
    .bind(id.to_string())
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_approval_is_audited_once_and_a_refused_one_leaves_no_trace() {
    let t = admin(ACME).await;
    let (id, _) = insert_doc(ACME, &Seed::new("review")).await;
    post(ACME, &format!("{}/approve", doc_path(id)), &t, None)
        .await
        .ok(200);
    let rows = approval_audit(id).await;
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].0, "approve_document");
    assert_eq!(rows[0].1, "arconte");
    assert_eq!(rows[0].2, Some(json!({"status": "review"})));
    assert_eq!(rows[0].3, Some(json!({"status": "approved"})));

    // The same document again, an unknown one and one with a validation error: refused, no audit.
    post(ACME, &format!("{}/approve", doc_path(id)), &t, None)
        .await
        .problem(409, "ARCONTE_INVALID_STATE", None);
    assert_eq!(approval_audit(id).await.len(), 1);
    let mut seed = Seed::new("review");
    seed.validation = json!([{"code": "TOTALS", "severity": "ERROR"}]);
    let (blocked, _) = insert_doc(ACME, &seed).await;
    post(ACME, &format!("{}/approve", doc_path(blocked)), &t, None)
        .await
        .problem(409, "ARCONTE_VALIDATION_ERRORS", None);
    assert!(approval_audit(blocked).await.is_empty());
    post(
        ACME,
        &format!("{}/approve", doc_path(Uuid::now_v7())),
        &t,
        None,
    )
    .await
    .problem(
        404,
        "ARCONTE_DOCUMENT_NOT_FOUND",
        Some("El documento no existe."),
    );
}
