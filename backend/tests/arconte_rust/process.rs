//! `POST /api/v1/arconte/process` (TS `arconte.routes.ts:45-72`, `arconte.service.ts:101-175`).

use super::*;
use std::time::Instant;

async fn rows_of(
    run_id: &str,
) -> Vec<(
    i16,
    String,
    bool,
    Option<String>,
    Option<String>,
    Option<String>,
)> {
    sqlx::query_as(
        "SELECT ordinal, model, is_error, cost_usd::text, error, response::text \
         FROM arconte_run_results WHERE run_id = $1::text::uuid ORDER BY ordinal",
    )
    .bind(run_id)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn runs_of(user: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM arconte_runs WHERE created_by = $1")
        .bind(user)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn n_models_fan_out_and_the_run_with_its_results_is_persisted() {
    stub::ensure();
    let t = arconte_user().await;
    let res = post_process(&t, process_body(&["ok/a", "ok/b", "ok/c"])).await;
    res.assert_status(200);
    assert!(res.content_type.starts_with("application/json"));
    assert_eq!(res.body["ok"], true);
    let run_id = res.body["runId"].as_str().unwrap().to_string();
    assert_eq!(
        Uuid::parse_str(&run_id).unwrap().get_version_num(),
        7,
        "UUIDv7 run id"
    );
    let results = res.body["results"].as_array().unwrap();
    assert_eq!(results.len(), 3);
    for (r, model) in results.iter().zip(["ok/a", "ok/b", "ok/c"]) {
        assert_eq!(
            (r["ok"].as_bool(), r["isError"].as_bool()),
            (Some(true), Some(false))
        );
        assert_eq!(r["modelo"], model, "request order");
        assert_eq!(r["error"], Value::Null);
        assert_eq!(r["documento"]["model"], model);
        let p = &r["procesamiento"];
        assert_eq!(p["modelo"], model);
        assert_eq!(p["tipo_archivo"], "application/pdf");
        assert_eq!(
            (&p["tokens_entrada"], &p["tokens_salida"]),
            (&json!(120), &json!(30))
        );
        assert!(p["latencia_ms"].as_i64().is_some_and(|ms| ms >= 0), "{p}");
        assert_eq!(
            p["costo_usd"], "0.00120000",
            "costs are decimal strings, never floats"
        );
        assert_eq!(p["costo_por_1000_docs_usd"], "1.20000000");
    }

    // Persisted: one run of this user in acme, three results in order, no prompt stored.
    let pool = sql().await;
    let (tenant, created_by, prompt, hint, models): (Uuid, Uuid, String, Option<String>, Vec<String>) =
        sqlx::query_as(
            "SELECT tenant_id, created_by, prompt, schema_hint, models FROM arconte_runs WHERE id = $1::text::uuid",
        )
        .bind(&run_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    let acme: Uuid = sqlx::query_scalar("SELECT id FROM tenants WHERE slug = 'acme'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        (tenant, created_by),
        (acme, sub(&t)),
        "created_by comes from the token"
    );
    assert_eq!((prompt.as_str(), hint), ("", None));
    assert_eq!(models, ["ok/a", "ok/b", "ok/c"]);
    let rows = rows_of(&run_id).await;
    assert_eq!(rows.len(), 3);
    for (i, (position, model, is_error, cost, error, response)) in rows.iter().enumerate() {
        assert_eq!(*position as usize, i);
        assert_eq!(model, ["ok/a", "ok/b", "ok/c"][i]);
        assert_eq!(
            (*is_error, cost.as_deref(), error),
            (false, Some("0.00120000"), &None)
        );
        assert!(response.as_deref().unwrap().contains("total"));
    }

    // It shows up in the history and its detail has the same three results.
    let list = runs(&t, "").await;
    list.assert_status(200);
    let listed = list.body["runs"].as_array().unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["runId"], run_id.as_str());
    assert_eq!(listed[0]["models"], json!(["ok/a", "ok/b", "ok/c"]));
    let detail = run(ACME, &t, &run_id).await;
    detail.assert_status(200);
    assert_eq!(detail.body["results"].as_array().unwrap().len(), 3);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_models_run_concurrently_not_one_after_another() {
    stub::ensure();
    let t = arconte_user().await;
    let started = Instant::now();
    let res = post_process(
        &t,
        process_body(&["delay/700", "delay/700", "delay/700", "delay/700"]),
    )
    .await;
    let elapsed = started.elapsed();
    res.assert_status(200);
    assert!(
        res.body["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["ok"] == true)
    );
    assert!(
        elapsed.as_millis() < 2400,
        "4 x 700 ms in parallel, took {elapsed:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn one_model_failing_is_its_own_error_result_not_a_failed_run() {
    stub::ensure();
    let t = arconte_user().await;
    let models = ["ok/a", "fail/500", "fail/okfalse", "fail/garbage"];
    let pool = sql().await;
    let mark = ai_ledger::mark(&pool).await;
    let res = post_process(&t, process_body(&models)).await;
    res.assert_status(200);
    assert_eq!(res.body["ok"], true);
    let r = res.body["results"].as_array().unwrap();
    assert_eq!(r.len(), 4);
    assert_eq!(r[0]["ok"], true);
    let spent = ai_ledger::since(&pool, "acme", "arconte_test", mark).await;
    assert_eq!(
        spent.len(),
        2,
        "only the calls that used a model: {spent:?}"
    );
    assert_eq!(
        (spent[0].0.as_deref(), spent[0].1),
        (Some("arconte"), Some(sub(&t)))
    );
    assert_eq!((spent[0].5, spent[0].6), (1200, true));
    // `ok: false` that says it used tokens is a use too, of unknown cost.
    assert_eq!(
        (spent[1].2.as_str(), spent[1].3, spent[1].5, spent[1].6),
        ("fail/okfalse", 5, 0, false)
    );
    for (i, message) in [
        (1, "No se pudo conectar con el servicio de lectura."),
        (2, "El servicio de lectura no pudo procesar el documento."),
        (3, "La respuesta del servicio de lectura no es válida."),
    ] {
        assert_eq!(
            (&r[i]["ok"], &r[i]["isError"]),
            (&json!(false), &json!(true)),
            "{i}"
        );
        assert_eq!(r[i]["documento"], Value::Null);
        assert_eq!(r[i]["modelo"], models[i]);
        assert!(
            r[i]["error"].as_str().unwrap().contains(message),
            "{i}: {}",
            r[i]
        );
        assert!(r[i]["error"].as_str().unwrap().len() <= 1000);
    }
    // An answer with an `error` keeps the metrics it reported; a failed call has none.
    assert!(r[2]["procesamiento"]["latencia_ms"].as_i64().is_some());
    assert_eq!(r[2]["procesamiento"]["tokens_entrada"], 5);
    assert_eq!(r[1]["procesamiento"]["latencia_ms"], Value::Null);
    assert_eq!(r[1]["procesamiento"]["costo_usd"], Value::Null);
    assert_eq!(
        r[1]["procesamiento"]["tipo_archivo"], "application/pdf",
        "defaults to the request mime"
    );

    // All four are stored, the failures with their message and no document.
    let rows = rows_of(res.body["runId"].as_str().unwrap()).await;
    assert_eq!(
        rows.iter().map(|r| r.2).collect::<Vec<_>>(),
        [false, true, true, true]
    );
    assert!(
        rows[1]
            .4
            .as_deref()
            .unwrap()
            .contains("No se pudo conectar con el servicio de lectura.")
    );
    assert_eq!(
        (rows[2].4.as_deref(), rows[2].5.as_deref()),
        (
            Some("El servicio de lectura no pudo procesar el documento."),
            None
        )
    );

    // The detail shows the message too (new member `error`) and a null response.
    let detail = run(ACME, &t, res.body["runId"].as_str().unwrap()).await;
    let d = detail.body["results"].as_array().unwrap();
    assert_eq!(d[0]["isError"], false);
    assert_eq!(
        (&d[2]["response"], &d[2]["isError"], &d[2]["error"]),
        (
            &Value::Null,
            &json!(true),
            &json!("El servicio de lectura no pudo procesar el documento.")
        )
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn an_upstream_timeout_is_a_per_model_error_and_the_run_still_answers_200() {
    stub::ensure();
    let t = arconte_user().await;
    let admin_token = admin(ACME).await;
    let settings = format!("{API}/settings");
    call(
        Method::PUT,
        ACME,
        &settings,
        Some(&admin_token),
        Some(json!({ "timeoutSec": 10 })),
    )
    .await
    .assert_status(200);
    let started = Instant::now();
    let res = post_process(&t, process_body(&["slow/x", "ok/a"])).await;
    res.assert_status(200);
    let elapsed = started.elapsed().as_secs();
    sqlx::query(
        "DELETE FROM arconte_settings WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')",
    )
    .execute(&sql().await)
    .await
    .unwrap();
    assert!(
        elapsed < 12,
        "answered at the company's 10 s timeout, not after the 12 s stub: {elapsed}"
    );
    let r = res.body["results"].as_array().unwrap();
    assert_eq!(r[0]["ok"], false);
    assert!(
        r[0]["error"]
            .as_str()
            .unwrap()
            .contains("La lectura tardó demasiado en responder."),
        "{}",
        r[0]
    );
    assert_eq!(r[1]["ok"], true);
    assert_eq!(rows_of(res.body["runId"].as_str().unwrap()).await.len(), 2);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn an_ok_without_a_documento_and_a_renamed_model_are_handled() {
    stub::ensure();
    let t = arconte_user().await;
    let res = post_process(&t, process_body(&["fail/nodoc", "rename/x"])).await;
    res.assert_status(200);
    let r = res.body["results"].as_array().unwrap();
    assert_eq!(r[0]["ok"], false);
    assert_eq!(
        r[0]["error"],
        "La respuesta del servicio de lectura no es válida."
    );
    // The model shown and stored is the chosen one, not the variant the provider reports.
    assert_eq!(
        (r[1]["ok"].as_bool(), r[1]["modelo"].as_str()),
        (Some(true), Some("rename/x"))
    );
    let rows = rows_of(res.body["runId"].as_str().unwrap()).await;
    assert_eq!(rows[1].1, "rename/x");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_prompt_is_forwarded_trimmed_or_built_from_the_schema_hint_or_the_default_one() {
    stub::ensure();
    let t = arconte_user().await;
    let doc = |res: &Res| res.body["results"][0]["documento"].clone();

    let mut body = process_body(&["echo/x"]);
    body["prompt"] = json!("  extrae todo  ");
    body["schemaHint"] = json!("{\"total\":0}");
    let res = post_process(&t, body).await;
    res.assert_status(200);
    let d = doc(&res);
    assert_eq!(d["prompt"], "extrae todo");
    assert_eq!(
        (&d["mime"], &d["base64Len"]),
        (&json!("application/pdf"), &json!(8))
    );
    let run_id = res.body["runId"].as_str().unwrap();
    let (prompt, hint): (String, Option<String>) =
        sqlx::query_as("SELECT prompt, schema_hint FROM arconte_runs WHERE id = $1::text::uuid")
            .bind(run_id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(
        (prompt.as_str(), hint.as_deref()),
        ("extrae todo", Some("{\"total\":0}"))
    );

    let mut body = process_body(&["echo/x"]);
    body["prompt"] = json!("   ");
    body["schemaHint"] = json!(" {\"total\":0} ");
    let res = post_process(&t, body).await;
    let d = doc(&res);
    let prompt = d["prompt"].as_str().unwrap();
    assert!(
        prompt.starts_with("Sos un extractor de datos de documentos."),
        "{prompt}"
    );
    assert!(
        prompt.contains("\n{\"total\":0}\nReglas: no inventes datos;"),
        "{prompt}"
    );

    let res = post_process(&t, process_body(&["echo/x"])).await;
    let d = doc(&res);
    let sent = d["prompt"].as_str().unwrap();
    assert!(
        sent.starts_with("Sos un extractor de datos de comprobantes fiscales argentinos"),
        "{sent}"
    );
    let (prompt,): (String,) =
        sqlx::query_as("SELECT prompt FROM arconte_runs WHERE id = $1::text::uuid")
            .bind(res.body["runId"].as_str().unwrap())
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(prompt, "", "TS stored `prompt ?? ''`");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_legacy_file_wrapper_of_the_bff_is_accepted() {
    stub::ensure();
    let t = arconte_user().await;
    let body = json!({
        "file": { "name": "a.png", "type": "image/png", "base64": "WFla" },
        "models": ["echo/x"]
    });
    let res = post_process(&t, body).await;
    res.assert_status(200);
    let d = &res.body["results"][0]["documento"];
    assert_eq!(
        (&d["mime"], &d["base64Len"]),
        (&json!("image/png"), &json!(4))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn invalid_bodies_are_400_validation_errors_and_nothing_is_stored() {
    stub::ensure();
    let t = arconte_user().await;
    let me = sub(&t);
    let five: Vec<&str> = vec!["ok/a", "ok/b", "ok/c", "ok/d", "ok/e"];
    let long = "m".repeat(201);
    let cases: Vec<(Value, Vec<&str>)> = vec![
        (json!({}), vec!["/base64", "/mime", "/models"]),
        (
            json!({"base64": "", "mime": "", "models": []}),
            vec!["/base64", "/mime", "/models"],
        ),
        (
            json!({"base64": "x", "mime": "y", "models": five}),
            vec!["/models"],
        ),
        (
            json!({"base64": "x", "mime": "y", "models": ["ok/a", ""]}),
            vec!["/models/1"],
        ),
        (
            json!({"base64": "x", "mime": "y", "models": ["ok/a", 5]}),
            vec!["/models/1"],
        ),
        (
            json!({"base64": "x", "mime": "y", "models": [long]}),
            vec!["/models/0"],
        ),
        (
            json!({"base64": "x", "mime": "y", "models": "ok/a"}),
            vec!["/models"],
        ),
        (
            json!({"base64": "x", "mime": "y", "models": ["ok/a"], "prompt": "a\u{0}b"}),
            vec!["/prompt"],
        ),
        (
            json!({"base64": 5, "mime": "y", "models": ["ok/a"]}),
            vec!["/base64"],
        ),
        (json!([1, 2]), vec!["/base64", "/mime", "/models"]),
    ];
    for (body, pointers) in cases {
        let res = post_process(&t, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), pointers, "{body}");
    }
    let res = post_process(&t, json!({"models": []})).await;
    let messages: Vec<&str> = res.body["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["detail"].as_str().unwrap())
        .collect();
    assert_eq!(
        messages,
        [
            "El archivo base64 es inválido.",
            "No se pudo inferir el tipo de archivo del base64.",
            "Selecciona al menos un modelo."
        ]
    );
    let path = format!("{API}/process");
    let raw = send(
        &env("TENANCY_BASE_URL"),
        Method::POST,
        ACME,
        &path,
        Some(&t),
        Some(b"{not json".to_vec()),
        None,
    )
    .await;
    raw.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(runs_of(me).await, 0, "a rejected request stores nothing");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_document_may_be_up_to_16_mib_far_above_the_global_1_mib_limit() {
    stub::ensure();
    let t = arconte_user().await;
    let mut body = process_body(&["ok/a"]);
    body["base64"] = json!("A".repeat(2 * 1024 * 1024));
    let res = post_process(&t, body).await;
    res.assert_status(200);
    assert_eq!(
        res.body["results"][0]["documento"]["base64Len"],
        2 * 1024 * 1024
    );

    // A declared length over 16 MiB is a 413 problem+json (the TS bodyLimit) without reading the body.
    let declared = |path: &str, bytes: usize| {
        format!(
            "POST {path} HTTP/1.1\r\nHost: {ACME}\r\nAuthorization: Bearer {t}\r\n\
             Content-Type: application/json\r\nContent-Length: {bytes}\r\nConnection: close\r\n\r\n"
        )
    };
    let res =
        raw_http::exchange(declared(&format!("{API}/process"), 16 * 1024 * 1024 + 1).as_bytes())
            .await;
    assert_eq!(res.status, 413);
    assert_eq!(res.json()["code"], "PAYLOAD_TOO_LARGE");
    // The larger limit belongs to this route only: 2 MiB on login keeps the global 1 MiB.
    let res = raw_http::exchange(declared("/api/v1/auth/login", 2 * 1024 * 1024).as_bytes()).await;
    assert_eq!(res.status, 413);
    assert_eq!(res.json()["code"], "PAYLOAD_TOO_LARGE");
}

#[tokio::test]
#[ignore = "requires ARCONTE_UNCONFIGURED_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_*"]
async fn without_openrouter_a_valid_run_is_503_upstream_not_configured_and_validation_comes_first()
{
    let base = env("ARCONTE_UNCONFIGURED_BASE_URL");
    let ip = format!("10.39.{}.{}", rand_octet(), rand_octet());
    let t = login_on(&base, ACME, Some(&ip)).await;
    let path = format!("{API}/process");
    let post = |body: Value| {
        let (base, t, ip) = (base.clone(), t.clone(), ip.clone());
        let path = path.clone();
        async move {
            let bytes = Some(serde_json::to_vec(&body).unwrap());
            send(&base, Method::POST, ACME, &path, Some(&t), bytes, Some(&ip)).await
        }
    };
    // Other tests share this user, so compare the run count before and after.
    let before = runs_of(sub(&t)).await;
    // TS order: the body is validated (400) before the gate (503).
    post(json!({}))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    let res = post(process_body(&["ok/a"])).await;
    res.assert_problem(503, "UPSTREAM_NOT_CONFIGURED");
    assert!(
        !res.body.to_string().contains("webhook"),
        "no URL or path in the error: {}",
        res.body
    );
    assert_eq!(
        runs_of(sub(&t)).await,
        before,
        "nothing is stored when the service is unavailable"
    );
    // Reading the history needs no upstream.
    let list = send(
        &base,
        Method::GET,
        ACME,
        &format!("{API}/runs"),
        Some(&t),
        None,
        Some(&ip),
    )
    .await;
    list.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn every_provider_failure_says_which_one_it_is_without_the_providers_text() {
    stub::ensure();
    let t = arconte_user().await;
    let unavailable =
        "No se pudo conectar con el servicio de lectura. Probá volver a procesar el documento.";
    // The company has no key of its own: the account that fails is the platform's.
    let account = "La lectura no está disponible por un problema con la cuenta de Vantegrate. Avisanos, o pedile a un administrador que cargue la clave de OpenRouter de tu empresa en Credenciales externas.";
    let cases = [
        ["fail/401", "fail/403", "fail/402", "fail/429"],
        ["fail/500", "fail/503", "fail/400", "fail/prose"],
    ];
    let messages = [
        [
            account,
            "OpenRouter no permitió esta lectura. Probá con otro modelo o avisale a Vantegrate.",
            account,
            "El servicio de lectura recibió demasiados pedidos. Esperá unos minutos y volvé a procesar el documento.",
        ],
        [
            unavailable,
            unavailable,
            "El servicio de lectura no pudo procesar el documento.",
            "El servicio de lectura no pudo procesar el documento.",
        ],
    ];
    for (models, expected) in cases.iter().zip(messages) {
        let pool = sql().await;
        let mark = ai_ledger::mark(&pool).await;
        let res = post_process(&t, process_body(models)).await;
        res.assert_status(200);
        let r = res.body["results"].as_array().unwrap();
        for (i, message) in expected.iter().enumerate() {
            assert_eq!(r[i]["ok"], false, "{}", r[i]);
            assert_eq!(r[i]["error"], *message, "{}", models[i]);
        }
        assert!(!res.body.to_string().contains("SECRET-PROVIDER-TEXT"));
        // A useless answer is still a spend; a refused call is not.
        let spent = ai_ledger::since(&pool, "acme", "arconte_test", mark).await;
        let used: Vec<(&str, i32, i64, bool)> = spent
            .iter()
            .map(|s| (s.2.as_str(), s.3, s.5, s.6))
            .collect();
        if models.contains(&"fail/prose") {
            assert_eq!(used, [("fail/prose", 120, 1200, true)]);
        } else {
            assert!(used.is_empty(), "{used:?}");
        }
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn an_answer_is_read_with_and_without_a_code_fence() {
    stub::ensure();
    let t = arconte_user().await;
    let res = post_process(&t, process_body(&["fence/json", "fence/plain", "ok/a"])).await;
    res.assert_status(200);
    let r = res.body["results"].as_array().unwrap();
    for result in r {
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["documento"]["total"], 100, "{result}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and OLD_WEBHOOK_ADDR"]
async fn a_picture_declared_as_a_pdf_is_sent_as_the_picture_it_is() {
    stub::ensure();
    let t = arconte_user().await;
    let model = format!("echo/{}", base("png-"));
    let mut body = process_body(&[&model]);
    body["base64"] = json!("iVBORw0KGgo=");
    body["prompt"] = json!("leé");
    post_process(&t, body).await.assert_status(200);
    assert_eq!(
        stub::bodies_for(&model),
        [json!({
            "model": model,
            "temperature": 0,
            "max_tokens": 4000,
            "reasoning": {"effort": "low"},
            "response_format": {"type": "json_object"},
            "usage": {"include": true},
            "messages": [{"role": "user", "content": [
                {"type": "text", "text": "leé"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,iVBORw0KGgo="}}
            ]}]
        })]
    );
    assert_eq!(
        stub::old_webhook_hits(),
        0,
        "the retired webhook is never called"
    );
}

fn rand_octet() -> u8 {
    (Uuid::now_v7().as_bytes()[15] % 250) + 1
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn arcontes_own_cap_stops_the_comparison_and_the_general_one_does_not() {
    stub::ensure();
    let t = arconte_user().await;
    let pool = sql().await;
    ai_caps::general_cap(&pool, "acme", 0, "pause").await;
    ai_caps::app_cap(&pool, "acme", "arconte", 0, "warn").await;
    post_process(&t, process_body(&["ok/a"]))
        .await
        .assert_status(200);

    ai_caps::app_cap(&pool, "acme", "arconte", 0, "pause").await;
    let mark = ai_ledger::mark(&pool).await;
    let stored = || async {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM arconte_runs")
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let before = stored().await;
    let res = post_process(&t, process_body(&["ok/a"])).await;
    res.assert_problem(429, "AI_APP_CAP_REACHED");
    assert_eq!(
        res.body["detail"],
        "Se llegó al tope mensual de IA de Arconte. Vuelve a estar disponible el mes próximo o cuando un administrador amplíe el tope de la aplicación."
    );
    assert_eq!(stored().await, before, "no run is stored");
    assert!(
        ai_ledger::since(&pool, "acme", "arconte_test", mark)
            .await
            .is_empty()
    );
    ai_caps::forget(&pool, "acme").await;
}
