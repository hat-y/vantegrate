//! Settings: defaults when nothing is stored, partial updates, validation with Spanish messages.

use super::*;

async fn reset_acme_settings() {
    sqlx::query("DELETE FROM arconte_settings WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')")
        .execute(&sql().await)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn settings_come_with_defaults_and_keep_what_was_saved() {
    let t = admin(ACME).await;
    let url = format!("{API}/settings");
    reset_acme_settings().await;

    let defaults = get(ACME, &url, &t).await.ok(200);
    assert_eq!(
        defaults,
        json!({
            "features": {
                "AutoApprove": true, "Reread": true, "Agreement": true, "ConfirmReading": true,
                "Duplicates": true, "Alerts": true, "FiscalCode": true, "Ask": true,
                "EmailIntake": false, "WhatsAppIntake": false, "WhatsAppReply": false
            },
            "fiscalFormats": ["AR"],
            "confidenceThreshold": 85, "amountPercent": 30, "pricePercent": 10, "oldDays": 180,
            "dueSoonDays": 7, "defaultDays": 30, "defaultExportFormat": "xlsx",
            "askObjects": ["arconte_documents", "arconte_document_lines"],
            "manualMinutes": 5, "readingModels": ["google/gemini-3.1-flash-lite"],
            "controlModel": "openai/gpt-4.1-mini", "timeoutSec": 120
        })
    );

    // A partial update changes only what it names (features merge by key).
    let saved = raw(
        Method::PUT,
        ACME,
        &url,
        Some(&t),
        Some(json!({
            "confidenceThreshold": 90, "features": {"WhatsAppIntake": true, "Ask": false},
            "readingModels": ["a/uno", "b/dos"], "controlModel": "c/control", "timeoutSec": 300,
            "defaultDays": 90, "defaultExportFormat": "csv-semicolon", "askObjects": ["arconte_documents"]
        })),
    )
    .await
    .ok(200);
    let read_back = get(ACME, &url, &t).await.ok(200);
    assert_eq!(saved, read_back);
    assert_eq!(read_back["confidenceThreshold"], 90);
    assert_eq!(
        read_back["amountPercent"], 30,
        "untouched members keep their value"
    );
    assert_eq!(read_back["features"]["WhatsAppIntake"], true);
    assert_eq!(read_back["features"]["Ask"], false);
    assert_eq!(read_back["features"]["AutoApprove"], true);
    assert_eq!(read_back["readingModels"], json!(["a/uno", "b/dos"]));
    assert_eq!(read_back["controlModel"], "c/control");
    assert_eq!(read_back["timeoutSec"], 300);
    assert_eq!(read_back["defaultDays"], 90);
    assert_eq!(read_back["defaultExportFormat"], "csv-semicolon");
    assert_eq!(read_back["askObjects"], json!(["arconte_documents"]));

    // The default period of the list follows the setting.
    assert_eq!(
        get(ACME, &format!("{API}/documents"), &t).await.ok(200)["days"],
        90
    );
    // Another tenant is unaffected.
    let globex_rows: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM arconte_settings WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'globex')",
    )
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(globex_rows, 0);
    reset_acme_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn invalid_settings_are_rejected_in_spanish_and_nothing_is_saved() {
    let t = admin(ACME).await;
    let url = format!("{API}/settings");
    reset_acme_settings().await;
    let body = json!({
        "confidenceThreshold": 49, "timeoutSec": 601, "amountPercent": 4, "pricePercent": 501,
        "oldDays": 29, "dueSoonDays": 61, "manualMinutes": 0, "defaultDays": 45,
        "defaultExportFormat": "pdf", "askObjects": ["clientes"], "features": {"Nope": true},
        "readingModels": [], "controlModel": "", "fiscalFormats": ["BR"], "color": "azul"
    });
    let res = raw(Method::PUT, ACME, &url, Some(&t), Some(body)).await;
    let problem = res.problem(400, "VALIDATION_ERROR", None);
    let by: std::collections::BTreeMap<&str, &str> = problem["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            (
                e["pointer"].as_str().unwrap(),
                e["detail"].as_str().unwrap(),
            )
        })
        .collect();
    let expected = [
        (
            "/confidenceThreshold",
            "Umbral de confianza (%) debe ser un número entero entre 50 y 100.",
        ),
        (
            "/timeoutSec",
            "Tiempo máximo de espera (s) debe ser un número entero entre 10 y 600.",
        ),
        (
            "/amountPercent",
            "Total por encima del promedio del proveedor (%) debe ser un número entero entre 5 y 500.",
        ),
        (
            "/pricePercent",
            "Aumento del precio unitario (%) debe ser un número entero entre 1 y 500.",
        ),
        (
            "/oldDays",
            "Días para considerar un documento antiguo debe ser un número entero entre 30 y 3650.",
        ),
        (
            "/dueSoonDays",
            "Días de anticipación para avisar un vencimiento debe ser un número entero entre 1 y 60.",
        ),
        (
            "/manualMinutes",
            "Minutos que lleva cargar un documento a mano debe ser un número entero entre 1 y 120.",
        ),
        (
            "/defaultDays",
            "Período que se muestra al abrir debe ser 30, 60, 90 o 365 días.",
        ),
        ("/askObjects", "No existe la entidad «clientes»."),
        ("/features/Nope", "No existe la función «Nope»."),
        ("/color", "unknown member"),
    ];
    for (pointer, detail) in expected {
        assert_eq!(by.get(pointer), Some(&detail), "{pointer}: {problem}");
    }
    for pointer in [
        "/defaultExportFormat",
        "/readingModels",
        "/controlModel",
        "/fiscalFormats",
    ] {
        assert!(by.contains_key(pointer), "{pointer}: {problem}");
    }
    // Nothing stored: still the defaults.
    assert_eq!(get(ACME, &url, &t).await.ok(200)["confidenceThreshold"], 85);

    // Boundaries are accepted.
    let edge = json!({"confidenceThreshold": 50, "timeoutSec": 600, "amountPercent": 500, "oldDays": 3650,
        "dueSoonDays": 1, "manualMinutes": 120, "defaultDays": 365, "defaultExportFormat": "tsv"});
    raw(Method::PUT, ACME, &url, Some(&t), Some(edge))
        .await
        .ok(200);
    reset_acme_settings().await;
}
