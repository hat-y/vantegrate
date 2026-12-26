//! Whose OpenRouter account reads a document: the company's own credential, else the platform's.

use super::*;

const CREDENTIAL: &str = "/api/v1/admin/external-credentials/openrouter";
const OWN_KEY: &str = "sk-or-v1-acme-own-key-for-arconte-tests";
const UNREADABLE: &str = "No se pudo leer la clave de OpenRouter de esta organización. Un administrador debe volver a cargarla.";

async fn store_own_key() {
    let t = admin(ACME).await;
    raw(
        Method::PUT,
        ACME,
        CREDENTIAL,
        Some(&t),
        Some(json!({ "secret": OWN_KEY })),
    )
    .await
    .ok(200);
}

async fn forget_own_key() {
    sqlx::query(
        "DELETE FROM external_credentials WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')",
    )
    .execute(&sql().await)
    .await
    .unwrap();
}

/// Uploads a PDF in `host`'s tenant and returns who paid for its reading.
async fn read_as(host: &str, prefix: &str) -> (Value, Vec<String>) {
    let t = admin(host).await;
    let bytes = pdf(&token(prefix));
    let res = upload(host, &t, &[("factura.pdf", &bytes)]).await.ok(200);
    let id = res["files"][0]["documentId"].as_str().unwrap().to_string();
    let doc = wait_read(host, &t, &id).await;
    let keys = stub::requests_for(&bytes)
        .iter()
        .map(|r| r["authorization"].as_str().unwrap().to_string())
        .collect();
    (doc, keys)
}

async fn process(host: &str, t: &str, base64: &str) -> Raw {
    let body = json!({ "base64": base64, "mime": "application/pdf", "models": ["read/good"] });
    raw(
        Method::POST,
        host,
        &format!("{API}/process"),
        Some(t),
        Some(body),
    )
    .await
}

pub(crate) async fn globex_licence(on: bool) {
    let statement = if on {
        "INSERT INTO tenant_modules (tenant_id, module_key) SELECT id, 'arconte' FROM tenants WHERE slug = 'globex' ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM tenant_modules WHERE module_key = 'arconte' AND tenant_id = (SELECT id FROM tenants WHERE slug = 'globex')"
    };
    sqlx::query(statement).execute(&sql().await).await.unwrap();
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and SERVER_LOG"]
async fn a_companys_reading_is_paid_by_its_own_key_and_never_by_anothers() {
    stub::ensure();
    forget_own_key().await;
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    let platform = format!("Bearer {PLATFORM_KEY}");
    let own = format!("Bearer {OWN_KEY}");

    let (doc, keys) = read_as(ACME, "platform-").await;
    assert_eq!(doc["model"], "read/good", "{doc}");
    assert_eq!(
        keys,
        std::slice::from_ref(&platform),
        "no own key: the platform's"
    );

    let had_licence: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tenant_modules m JOIN tenants t ON t.id = m.tenant_id \
         WHERE t.slug = 'globex' AND m.module_key = 'arconte')",
    )
    .fetch_one(&sql().await)
    .await
    .unwrap();
    globex_licence(true).await;
    store_own_key().await;
    let (_, acme_keys) = read_as(ACME, "own-").await;
    let (_, globex_keys) = read_as(GLOBEX, "other-").await;
    let (acme_t, globex_t) = (admin(ACME).await, admin(GLOBEX).await);
    let compare_acme = base64::engine::general_purpose::STANDARD.encode(token("cmp-acme-"));
    let compare_globex = base64::engine::general_purpose::STANDARD.encode(token("cmp-globex-"));
    process(ACME, &acme_t, &compare_acme).await.ok(200);
    process(GLOBEX, &globex_t, &compare_globex).await.ok(200);
    let paid = |base64: &str| {
        let file = base64::engine::general_purpose::STANDARD
            .decode(base64)
            .unwrap();
        stub::requests_for(&file)[0]["authorization"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let compared = (paid(&compare_acme), paid(&compare_globex));
    forget_own_key().await;
    if !had_licence {
        globex_licence(false).await;
    }
    reset_settings().await;

    assert_eq!(acme_keys, std::slice::from_ref(&own));
    assert_eq!(globex_keys, std::slice::from_ref(&platform));
    assert_eq!(compared, (own, platform));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_unreadable_own_key_is_an_error_and_never_falls_back_to_the_platforms() {
    stub::ensure();
    forget_own_key().await;
    configure(&["read/good"], "ctrl/agree", json!({})).await;
    store_own_key().await;
    sqlx::query(
        "UPDATE external_credentials SET ciphertext = decode(repeat('00', 40), 'hex') \
         WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')",
    )
    .execute(&sql().await)
    .await
    .unwrap();
    let (doc, keys) = read_as(ACME, "unreadable-").await;
    let t = admin(ACME).await;
    let file = token("cmp-unreadable-");
    let compared = process(
        ACME,
        &t,
        &base64::engine::general_purpose::STANDARD.encode(&file),
    )
    .await;
    forget_own_key().await;
    reset_settings().await;

    assert_eq!(doc["status"], "error", "{doc}");
    assert_eq!(doc["errorMessage"], UNREADABLE);
    assert!(keys.is_empty(), "nothing was sent: {keys:?}");
    let problem = compared.problem(503, "CREDENTIAL_UNREADABLE");
    assert_eq!(problem["detail"], UNREADABLE);
    assert!(stub::requests_for(file.as_bytes()).is_empty());
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, OPENROUTER_STUB_ADDR and SERVER_LOG"]
async fn no_key_document_or_provider_text_reaches_the_server_log() {
    stub::ensure();
    forget_own_key().await;
    configure(&["fail/402"], "ctrl/agree", json!({})).await;
    store_own_key().await;
    let marker = token("logged-");
    let (t, id, bytes) = upload_one(&marker).await;
    let doc = wait_read(ACME, &t, &id).await;
    forget_own_key().await;
    reset_settings().await;
    assert_eq!(doc["status"], "error", "{doc}");

    let log = std::fs::read_to_string(env("SERVER_LOG")).unwrap();
    assert!(log.contains("arconte.read"), "the failure is logged");
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    for secret in [OWN_KEY, PLATFORM_KEY, &data, &marker, stub::PROVIDER_TEXT] {
        assert!(!log.contains(secret), "{secret} is in the server log");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_failure_of_the_companys_own_account_says_what_its_administrator_can_do() {
    stub::ensure();
    store_own_key().await;
    let mut said = Vec::new();
    for model in ["fail/401", "fail/402", "fail/403", "fail/429"] {
        configure(&[model], "ctrl/agree", json!({})).await;
        let (doc, _) = read_as(ACME, "own-fails-").await;
        assert_eq!(doc["status"], "error", "{model}: {doc}");
        said.push(doc["errorMessage"].as_str().unwrap().to_string());
    }
    forget_own_key().await;
    reset_settings().await;
    assert_eq!(
        said,
        [
            "OpenRouter rechazó la clave. Un administrador tiene que revisarla en Credenciales externas.",
            "La cuenta de OpenRouter no tiene saldo. Cargá crédito y volvé a procesar el documento.",
            "OpenRouter no permitió esta lectura. Probá con otro modelo o pedile a un administrador que revise la clave en Credenciales externas.",
            "La cuenta de OpenRouter recibió demasiados pedidos. Esperá unos minutos y volvé a procesar el documento.",
        ]
    );
}
