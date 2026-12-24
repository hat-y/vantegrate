//! What the monthly caps stop in VantiOS (T26): a turn inside Arconte or Sellium also obeys that
//! app's cap; turns outside them, voice, the knowledge search and the playground obey the cap of
//! `vantios`. The general cap keeps applying to all of VantiOS, and it answers first.

use super::*;
use crate::ai_caps;
use crate::voice::{send, set_voice, webm};

const APP_CAP: &str = "AI_APP_CAP_REACHED";
const GENERAL: &str = "VANTIOS_QUOTA_EXHAUSTED";

/// One run in the app of `context` (`None`: outside any app): `(status, problem body)`.
async fn turn(token: &str, thread: &str, app: Option<&str>, text: &str) -> (u16, Value) {
    let mut body = json!({ "text": text });
    if let Some(app) = app {
        let tab = if app == "arconte" { "consola" } else { "panel" };
        body["context"] = json!({ "app": app, "tab": tab });
    }
    let res = reqwest::Client::new()
        .post(format!(
            "{}/api/v1/ai/threads/{thread}/runs",
            env("TENANCY_BASE_URL")
        ))
        .header("host", ACME)
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .unwrap();
    let status = res.status().as_u16();
    let text = res.text().await.unwrap();
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

async fn plain(token: &str, thread: &str, app: Option<&str>) -> (u16, Value) {
    turn(token, thread, app, "[[S:plain]] hola").await
}

async fn fresh() -> (String, String) {
    stub::ensure();
    ai_caps::forget(&sql().await, "acme").await;
    reset_settings().await;
    forget_spent().await;
    let token = admin().await;
    let thread = new_thread(&env("TENANCY_BASE_URL"), ACME, &token, None).await;
    (token, thread)
}

async fn done() {
    forget_spent().await;
    ai_caps::forget(&sql().await, "acme").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_apps_cap_stops_the_turns_of_that_app_only_once_it_is_reached() {
    let (token, thread) = fresh().await;
    let pool = sql().await;
    // One cent, and one micro-USD less than it spent in Arconte this month. What other tests of
    // the tenant spent goes away first, so the figure is exact.
    sqlx::query("DELETE FROM ai_usage_ledger WHERE tenant_id = $1")
        .bind(tenant_id(&pool).await)
        .execute(&pool)
        .await
        .unwrap();
    ai_caps::app_cap(&pool, "acme", "arconte", 1, "pause").await;
    sqlx::query(
        "INSERT INTO ai_usage_ledger (id, tenant_id, spend_app, source, model, cost_micro_usd) \
         VALUES ($1, $2, 'arconte', 'arconte_read', 'test/spent', 9999)",
    )
    .bind(Uuid::now_v7())
    .bind(tenant_id(&pool).await)
    .execute(&pool)
    .await
    .unwrap();
    let (status, body) = plain(&token, &thread, Some("arconte")).await;
    assert_eq!(status, 200, "{body}");

    sqlx::query("UPDATE ai_usage_ledger SET cost_micro_usd = 10000 WHERE spend_app = 'arconte' AND model = 'test/spent' AND tenant_id = $1")
        .bind(tenant_id(&pool).await)
        .execute(&pool)
        .await
        .unwrap();
    let calls = stub::count();
    let (status, body) = plain(&token, &thread, Some("arconte")).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (429, Some(APP_CAP)),
        "{body}"
    );
    assert_eq!(
        body["detail"],
        "Se llegó al tope mensual de IA de Arconte. Vuelve a estar disponible el mes próximo o cuando un administrador amplíe el tope de la aplicación."
    );
    assert_eq!(stub::count(), calls, "the model was not asked");
    for app in [Some("sellium"), None] {
        let (status, body) = plain(&token, &thread, app).await;
        assert_eq!(status, 200, "{app:?}: {body}");
    }

    // A warning cap stops nothing.
    ai_caps::app_cap(&pool, "acme", "arconte", 0, "warn").await;
    let (status, body) = plain(&token, &thread, Some("arconte")).await;
    assert_eq!(status, 200, "{body}");

    // The general cap answers first; when it degrades, the app's cap still stops.
    ai_caps::app_cap(&pool, "acme", "arconte", 0, "pause").await;
    ai_caps::general_cap(&pool, "acme", 0, "pause").await;
    let (status, body) = plain(&token, &thread, Some("arconte")).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (429, Some(GENERAL)),
        "{body}"
    );
    ai_caps::general_cap(&pool, "acme", 0, "degrade").await;
    let (status, body) = plain(&token, &thread, Some("arconte")).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (429, Some(APP_CAP)),
        "{body}"
    );
    done().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_vantios_cap_stops_what_runs_outside_the_apps() {
    let (token, thread) = fresh().await;
    let pool = sql().await;
    ai_caps::app_cap(&pool, "acme", "vantios", 0, "pause").await;
    set_voice(true, 90).await;
    let calls = stub::count();
    let transcriptions = stub::transcription_count();

    let (status, body) = plain(&token, &thread, None).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (429, Some(APP_CAP)),
        "{body}"
    );
    assert_eq!(
        body["detail"],
        "Se llegó al tope mensual de IA de VantiOS. Vuelve a estar disponible el mes próximo o cuando un administrador amplíe el tope de la aplicación."
    );
    let voice = send(&token, &thread, &webm("SAY:hola;"), Some("3")).await;
    voice.assert_status(429);
    assert_eq!(voice.body["code"], APP_CAP);
    let narrow = make_set(&token, &["app.arconte:visible"]).await;
    let playground = admin_call(
        Method::POST,
        "/playground",
        &token,
        Some(json!({ "text": "[[S:plain]] hola", "asPermissionSet": narrow })),
    )
    .await;
    playground.assert_status(429);
    assert_eq!(playground.body["code"], APP_CAP);
    assert_eq!(
        (stub::count(), stub::transcription_count()),
        (calls, transcriptions)
    );

    // Inside an app it is that app's business, and its knowledge search falls back to text.
    let embeddings = stub::embeddings_count();
    let (status, body) = turn(
        &token,
        &thread,
        Some("arconte"),
        r#"[[S:tool|kb.search|{"query":"conversaciones"}]] buscá"#,
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(stub::embeddings_count(), embeddings, "no query embedding");
    done().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn without_the_general_cap_vantios_goes_on_whatever_was_spent() {
    let (token, thread) = fresh().await;
    let pool = sql().await;
    ai_caps::general_cap(&pool, "acme", 0, "pause").await;
    sqlx::query("UPDATE ai_tenant_settings SET monthly_budget_cents = NULL WHERE tenant_id = $1")
        .bind(tenant_id(&pool).await)
        .execute(&pool)
        .await
        .unwrap();
    spend(1_000_000_000).await;
    let (status, body) = plain(&token, &thread, None).await;
    assert_eq!(status, 200, "{body}");
    done().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_turn_outside_the_apps_counts_for_vantios_even_in_a_thread_that_began_in_arconte() {
    let (token, thread) = fresh().await;
    let pool = sql().await;
    sqlx::query("DELETE FROM ai_usage_ledger WHERE tenant_id = $1")
        .bind(tenant_id(&pool).await)
        .execute(&pool)
        .await
        .unwrap();
    for app in [Some("arconte"), None] {
        let (status, body) = plain(&token, &thread, app).await;
        assert_eq!(status, 200, "{app:?}: {body}");
    }
    for app in ["arconte", "vantios"] {
        let path = format!("/api/v1/admin/ai-usage?app={app}");
        let page: Value = reqwest::Client::new()
            .get(format!("{}{path}", env("TENANCY_BASE_URL")))
            .header("host", ACME)
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(page["uses"], 1, "{app}: {page}");
    }
    done().await;
}
