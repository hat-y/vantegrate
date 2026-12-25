//! The reading job: mapping, statuses, failures, reprocess and the control re-reading.

use super::*;

const REPROCESS_FROM_ERROR: &str = "reprocess";

fn num(v: &Value) -> f64 {
    v.as_str()
        .map(|s| s.parse::<f64>().unwrap())
        .or_else(|| v.as_f64())
        .unwrap_or_else(|| panic!("not a number: {v}"))
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_clean_reading_fills_the_document_and_lines_and_validates_it() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let (cuit, number) = (valid_cuit(), fresh_number());
    let marker = format!("{} cuit={cuit} number={number}", token("good-"));
    let (t, id, bytes) = upload_one(&marker).await;
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["status"], "validated", "{doc}");
    assert_eq!(doc["errorMessage"], Value::Null);
    assert_eq!(doc["documentType"], "Factura");
    assert_eq!(doc["letter"], "A");
    assert_eq!(doc["supplierName"], "Ferretería Sur S.A.");
    assert_eq!(doc["supplierTaxId"], dashed(&cuit));
    assert_eq!(doc["buyerName"], "Comercial Sur Austral S.R.L.");
    assert_eq!(doc["buyerTaxId"], "30-36151743-8");
    assert_eq!(doc["pointOfSale"], "0004");
    assert_eq!(doc["documentNumber"], number);
    assert_eq!(doc["issueDate"], "2026-06-18");
    assert_eq!(doc["dueDate"], Value::Null);
    assert_eq!(doc["cae"], "70123456789012");
    assert_eq!(doc["caeDueDate"], "2026-06-28");
    assert_eq!(doc["currency"], "ARS");
    assert_eq!(doc["paymentTerms"], "Contado");
    assert_eq!(doc["notes"], "Sello de recibido a mano");
    assert_eq!(num(&doc["netAmount"]), 1000.0);
    assert_eq!(num(&doc["vatAmount"]), 210.0);
    assert_eq!(num(&doc["totalAmount"]), 1210.0);
    assert_eq!(doc["supplierForeign"], false);
    assert_eq!(num(&doc["confidence"]), 95.0);
    assert_eq!(doc["fieldConfidence"]["totalAmount"], 95);
    assert_eq!(doc["fieldConfidence"]["documentNumber"], 95);
    assert!(
        doc["fieldConfidence"].get("dueDate").is_none(),
        "no value, no confidence"
    );
    assert_eq!(doc["model"], "read/good");
    assert!(doc["processingMs"].as_i64().is_some());
    assert_eq!(doc["humanTouched"], false);
    let lines = doc["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["lineNumber"], 1);
    assert_eq!(lines[0]["code"], "T-10");
    assert_eq!(lines[0]["description"], "Tornillos 10 mm");
    assert_eq!(num(&lines[0]["quantity"]), 10.0);
    assert_eq!(lines[0]["unit"], "u");
    assert_eq!(num(&lines[0]["unitPrice"]), 50.0);
    assert_eq!(num(&lines[0]["vatRate"]), 21.0);
    assert_eq!(num(&lines[1]["amount"]), 500.0);
    assert_eq!(lines[1]["description"], "Flete");
    let key: Option<String> =
        sqlx::query_scalar("SELECT unique_key FROM arconte_documents WHERE id = $1")
            .bind(id.parse::<Uuid>().unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(
        key.as_deref(),
        Some(format!("{cuit}|Factura|A|4|{}", number.trim_start_matches('0')).as_str())
    );

    // What the server sent to OpenRouter: once (the confidence is high: no re-read).
    let sent = stub::requests_for(&bytes);
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0]["authorization"], format!("Bearer {PLATFORM_KEY}"));
    let prompt = sent[0]["prompt"].as_str().unwrap();
    assert!(prompt.starts_with("Sos Arconte"), "{prompt}");
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    assert_eq!(
        sent[0]["body"],
        json!({
            "model": "read/good",
            "temperature": 0,
            "max_tokens": 4000,
            "reasoning": {"effort": "low"},
            "response_format": {"type": "json_object"},
            "usage": {"include": true},
            "messages": [{"role": "user", "content": [
                {"type": "text", "text": prompt},
                {"type": "file", "file": {"filename": "documento.pdf",
                    "file_data": format!("data:application/pdf;base64,{data}")}}
            ]}],
            "plugins": [{"id": "file-parser", "pdf": {"engine": "native"}}]
        })
    );
    assert_eq!(
        stub::old_webhook_hits(),
        0,
        "the retired webhook is never called"
    );
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_doubtful_reading_goes_to_review_and_the_default_model_is_the_flows() {
    stub::ensure();
    // Reread off: the doubt stays for a person. Defaults otherwise: the first reading model is the
    // default one of the settings.
    reset_settings().await;
    let t = admin(ACME).await;
    let settings = get(ACME, &format!("{API}/settings"), &t).await.ok(200);
    assert_eq!(settings["readingModels"][0], "google/gemini-3.1-flash-lite");
    configure(
        &["read/low"],
        "ctrl/agree",
        json!({"features": {"Reread": false}}),
    )
    .await;
    let (t, id, bytes) = upload_one(&token("low-")).await;
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["status"], "review", "{doc}");
    assert_eq!(doc["fieldConfidence"]["documentNumber"], 60);
    assert!(num(&doc["confidence"]) < 85.0);
    assert_eq!(
        stub::requests_for(&bytes).len(),
        1,
        "no re-reading with Reread off"
    );
    // The doubt is a validation: CONFIDENCE warns, and no second reading wrote a REREAD note.
    let validation = doc["validation"].as_array().unwrap();
    assert!(
        validation.iter().all(|c| c["code"] != "REREAD"),
        "{validation:?}"
    );
    let confidence = validation
        .iter()
        .find(|c| c["code"] == "CONFIDENCE")
        .unwrap();
    assert_eq!(confidence["severity"], "WARN");
    assert!(
        confidence["message"]
            .as_str()
            .unwrap()
            .starts_with("Por debajo del umbral de 85%: "),
        "{confidence}"
    );
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn provider_failures_end_in_error_with_a_spanish_message() {
    stub::ensure();
    let cases = [
        (
            "fail/500",
            "No se pudo conectar con el servicio de lectura. Probá volver a procesar el documento.",
        ),
        (
            "slow/timeout",
            "La lectura tardó demasiado en responder. Probá volver a procesar el documento.",
        ),
        (
            "fail/okfalse",
            "El servicio de lectura no pudo procesar el documento.",
        ),
        (
            "fail/garbage",
            "El servicio de lectura no pudo procesar el documento.",
        ),
        (
            "fail/nodoc",
            "La lectura no devolvió los datos del comprobante.",
        ),
        (
            "fail/prose",
            "El servicio de lectura no pudo procesar el documento.",
        ),
        (
            "fail/cut",
            "El documento tiene demasiado contenido y la lectura quedó cortada. Dividilo en partes, probá con otro modelo o cargalo a mano.",
        ),
        ("fail/401", PLATFORM_ACCOUNT),
        ("fail/403", PLATFORM_NOT_ALLOWED),
        ("fail/402", PLATFORM_ACCOUNT),
        ("fail/429", PLATFORM_TOO_MANY),
        (
            "fail/503",
            "No se pudo conectar con el servicio de lectura. Probá volver a procesar el documento.",
        ),
    ];
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;
    for (model, message) in cases {
        // The wait per call is the tenant's `timeoutSec` (10 s at least): `slow/*` takes 12 s.
        configure(&[model], "ctrl/agree", json!({"timeoutSec": 10})).await;
        let (t, id, _) = upload_one(&token("fail-")).await;
        let doc = wait_read(ACME, &t, &id).await;
        assert_eq!(doc["status"], "error", "{model}: {doc}");
        assert_eq!(doc["errorMessage"], message, "{model}");
        assert_eq!(doc["lines"], json!([]), "{model}");
        assert_eq!(doc["model"], Value::Null, "{model}");
    }
    // Only the calls a model answered are a spend, even if the answer was useless.
    let spent = ai_ledger::since(&pool, "acme", "arconte_read", mark).await;
    let used = |model: &str| {
        let app = Some("arconte".to_string());
        (app, None, model.to_string(), 100, 50, 1000, true)
    };
    assert_eq!(
        spent,
        [used("fail/nodoc"), used("fail/prose"), used("fail/cut")]
    );
    reset_settings().await;
}

/// No company of these cases has its own key: the account that fails is the platform's.
const PLATFORM_ACCOUNT: &str = "La lectura no está disponible por un problema con la cuenta de Vantegrate. Avisanos, o pedile a un administrador que cargue la clave de OpenRouter de tu empresa en Credenciales externas.";
const PLATFORM_NOT_ALLOWED: &str =
    "OpenRouter no permitió esta lectura. Probá con otro modelo o avisale a Vantegrate.";
const PLATFORM_TOO_MANY: &str = "El servicio de lectura recibió demasiados pedidos. Esperá unos minutos y volvé a procesar el documento.";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_answer_inside_a_code_fence_is_read_too() {
    stub::ensure();
    for model in ["fence/json", "fence/plain"] {
        configure(&[model], "ctrl/agree", json!({})).await;
        let marker = format!(
            "{} cuit={} number={}",
            token("fence-"),
            valid_cuit(),
            fresh_number()
        );
        let (t, id, _) = upload_one(&marker).await;
        let doc = wait_read(ACME, &t, &id).await;
        assert_eq!(doc["status"], "validated", "{model}: {doc}");
        assert_eq!(doc["supplierName"], "Ferretería Sur S.A.", "{model}");
    }
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_unreadable_stored_file_is_an_error_too() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let (t, id, bytes) = upload_one(&token("lost-")).await;
    wait_read(ACME, &t, &id).await;
    // The reference to the stored file is lost: reprocessing cannot read it.
    sqlx::query("UPDATE arconte_documents SET storage_key = NULL WHERE id = $1")
        .bind(id.parse::<Uuid>().unwrap())
        .execute(&sql().await)
        .await
        .unwrap();
    raw(
        Method::POST,
        ACME,
        &format!("{}/reprocess", doc_path(&id)),
        Some(&t),
        None,
    )
    .await
    .ok(200);
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["status"], "error");
    assert_eq!(
        doc["errorMessage"],
        "No se pudo recuperar el archivo subido. Probá volver a subirlo."
    );
    assert_eq!(
        stub::requests_for(&bytes).len(),
        1,
        "the file was not sent again"
    );
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn reprocess_reads_the_file_again() {
    stub::ensure();
    let _ = REPROCESS_FROM_ERROR;
    configure(&["fail/500"], "ctrl/agree", json!({})).await;
    let (t, id, bytes) = upload_one(&token("again-")).await;
    let failed = wait_read(ACME, &t, &id).await;
    assert_eq!(failed["status"], "error");
    // The tenant fixes its setting; reprocess enqueues the same job.
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let res = raw(
        Method::POST,
        ACME,
        &format!("{}/reprocess", doc_path(&id)),
        Some(&t),
        None,
    )
    .await
    .ok(200);
    assert_eq!(res["status"], "processing");
    assert_eq!(res["errorMessage"], Value::Null);
    let queued: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM jobs WHERE queue = 'arconte.read' AND payload->>'documentId' = $1",
    )
    .bind(&id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(queued, 2, "the upload's job and the reprocess job");
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["status"], "validated", "{doc}");
    assert_eq!(doc["errorMessage"], Value::Null);
    assert_eq!(doc["supplierName"], "Ferretería Sur S.A.");
    assert_eq!(doc["lines"].as_array().unwrap().len(), 2);
    let models: Vec<Value> = stub::requests_for(&bytes)
        .iter()
        .map(|r| r["model"].clone())
        .collect();
    assert_eq!(models, ["fail/500", "read/good"]);
    // A second reprocess replaces the lines instead of adding to them.
    raw(
        Method::POST,
        ACME,
        &format!("{}/reprocess", doc_path(&id)),
        Some(&t),
        None,
    )
    .await
    .ok(200);
    let again = wait_read(ACME, &t, &id).await;
    assert_eq!(again["lines"].as_array().unwrap().len(), 2);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_low_confidence_reading_is_read_again_with_the_control_model() {
    stub::ensure();
    configure(&["read/low"], "ctrl/agree", json!({})).await;
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;
    let number = fresh_number();
    let (t, id, bytes) = upload_one(&format!("{} number={number}", token("reread-"))).await;
    let doc = wait_read(ACME, &t, &id).await;
    let sent = stub::requests_for(&bytes);
    let models: Vec<&str> = sent.iter().map(|r| r["model"].as_str().unwrap()).collect();
    assert_eq!(
        models,
        ["read/low", "ctrl/agree"],
        "first reading, then the control model"
    );
    let note = sent[1]["prompt"].as_str().unwrap();
    assert!(note.starts_with("Sos Arconte"), "the same prompt");
    assert!(
        note.contains(&format!("numero (leído antes: {number})")),
        "{note}"
    );
    assert!(!sent[0]["prompt"].as_str().unwrap().contains("leído antes"));

    // Both readings are billed, so both are in the ledger as Arconte's, by nobody in particular.
    let row = |model: &str| {
        let app = Some("arconte".to_string());
        (app, None, model.to_string(), 100, 50, 1000, true)
    };
    assert_eq!(
        ai_ledger::since(&pool, "acme", "arconte_read", mark).await,
        [row("read/low"), row("ctrl/agree")]
    );

    // The first reading stays the document's value; the confidence moves per field.
    assert_eq!(doc["model"], "read/low");
    assert_eq!(
        num(&doc["totalAmount"]),
        1210.0,
        "the control's 1200 is not taken"
    );
    let c = &doc["fieldConfidence"];
    assert_eq!(
        c["documentNumber"], 85,
        "agreeing doubt rises to the threshold"
    );
    assert_eq!(c["issueDate"], 85);
    assert_eq!(c["supplierName"], 85);
    assert!(
        c["totalAmount"].as_i64().unwrap() < 85,
        "the disagreement is flagged: {c}"
    );
    assert_eq!(doc["status"], "review");
    let check = &doc["validation"][0];
    assert_eq!(check["code"], "REREAD");
    assert_eq!(check["severity"], "WARN");
    let message = check["message"].as_str().unwrap();
    assert!(message.starts_with("Relectura."), "{message}");
    assert!(
        message.contains("Coinciden:") && message.contains("número"),
        "{message}"
    );
    assert!(message.contains("Difieren: total."), "{message}");

    // Agreement off: two equal readings do not settle a doubt.
    configure(
        &["read/low"],
        "ctrl/agree",
        json!({"features": {"Agreement": false}}),
    )
    .await;
    let (t, id, _) = upload_one(&token("reread-noagree-")).await;
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["fieldConfidence"]["documentNumber"], 60);
    assert_eq!(doc["status"], "review");
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_failed_control_reading_keeps_the_first_one() {
    stub::ensure();
    configure(&["read/low"], "fail/500", json!({})).await;
    let (t, id, bytes) = upload_one(&token("reread-fail-")).await;
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(stub::requests_for(&bytes).len(), 2);
    assert_eq!(doc["status"], "review", "{doc}");
    assert_eq!(doc["model"], "read/low");
    assert_eq!(doc["fieldConfidence"]["documentNumber"], 60);
    assert_eq!(doc["supplierName"], "Ferretería Sur S.A.");
    let check = &doc["validation"][0];
    assert_eq!(check["code"], "REREAD");
    assert_eq!(check["severity"], "WARN");
    assert_eq!(
        check["message"],
        "La relectura no se pudo completar: se conserva la primera lectura."
    );
    reset_settings().await;
}

const CAP_MESSAGE: &str = "Arconte llegó a su tope mensual de IA y no leyó este documento. Cargalo a mano o tocá Releer cuando se amplíe el tope o empiece el mes.";

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn arcontes_own_cap_stops_the_reading_and_the_document_is_not_lost() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let pool = sql().await;
    ai_caps::app_cap(&pool, "acme", "arconte", 0, "pause").await;
    let mark = ai_ledger::mark(&pool).await;
    let (cuit, number) = (valid_cuit(), fresh_number());
    let marker = format!("{} cuit={cuit} number={number}", token("capped-"));
    let (t, id, bytes) = upload_one(&marker).await;
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["status"], "error", "{doc}");
    assert_eq!(doc["errorMessage"], CAP_MESSAGE);
    assert!(stub::requests_for(&bytes).is_empty(), "nothing was sent");
    assert!(
        ai_ledger::since(&pool, "acme", "arconte_read", mark)
            .await
            .is_empty()
    );
    // A person can enter it by hand...
    let edited = raw(
        Method::PATCH,
        ACME,
        &doc_path(&id),
        Some(&t),
        Some(json!({ "supplierName": "Cargado a mano" })),
    )
    .await
    .ok(200);
    assert_eq!(edited["supplierName"], "Cargado a mano");
    // ...or read it again once the cap allows it.
    ai_caps::forget(&pool, "acme").await;
    raw(
        Method::POST,
        ACME,
        &format!("{}/reprocess", doc_path(&id)),
        Some(&t),
        None,
    )
    .await
    .ok(200);
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["status"], "validated", "{doc}");
    assert_eq!(stub::requests_for(&bytes).len(), 1);

    // Reading a good document again while capped is refused: it keeps its state and its data.
    ai_caps::app_cap(&pool, "acme", "arconte", 0, "pause").await;
    let refused = raw(
        Method::POST,
        ACME,
        &format!("{}/reprocess", doc_path(&id)),
        Some(&t),
        None,
    )
    .await
    .ok(429);
    assert_eq!(refused["code"], "AI_APP_CAP_REACHED");
    let kept = raw(Method::GET, ACME, &doc_path(&id), Some(&t), None)
        .await
        .ok(200);
    assert_eq!(kept["status"], "validated");
    assert_eq!(kept["supplierName"], doc["supplierName"]);
    ai_caps::forget(&pool, "acme").await;
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn neither_the_general_cap_nor_a_warning_cap_stops_the_reading() {
    stub::ensure();
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let pool = sql().await;
    ai_caps::general_cap(&pool, "acme", 0, "pause").await;
    ai_caps::app_cap(&pool, "acme", "arconte", 0, "warn").await;
    ai_caps::app_cap(&pool, "acme", "sellium", 0, "pause").await;
    let marker = format!(
        "{} cuit={} number={}",
        token("uncapped-"),
        valid_cuit(),
        fresh_number()
    );
    let (t, id, bytes) = upload_one(&marker).await;
    let doc = wait_read(ACME, &t, &id).await;
    assert_eq!(doc["status"], "validated", "{doc}");
    assert_eq!(stub::requests_for(&bytes).len(), 1);
    ai_caps::forget(&pool, "acme").await;
    reset_settings().await;
}
