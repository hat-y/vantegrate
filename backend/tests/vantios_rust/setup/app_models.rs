//! VantiOS model per app (S13 of vantios-knowledge): the Setup of Arconte and of Sellium choose the
//! principal and the light model VantiOS uses in that app (`/api/v1/admin/vantios/apps/{app}/models`,
//! grant `tool.vantios-models:execute`). Without a choice the models of Consumo y topes apply; the
//! turn of an app sends the app's model to the OpenRouter stand-in, a turn of the other app keeps the
//! tenant's, and the budget degrade rule uses the light model of the app.

use super::*;
use crate::turns::{ledger_of, refused_run};

const TENANT_MAIN: &str = "google/gemini-2.5-pro";
const TENANT_LIGHT: &str = "google/gemini-2.5-flash";
const ARCONTE_MAIN: &str = "vendor/free-model";
const ARCONTE_LIGHT: &str = "openai/gpt-6-luna";

async fn app_call(method: Method, app: &str, token: &str, body: Option<Value>) -> Res {
    admin_call(method, &format!("/apps/{app}/models"), token, body).await
}

async fn forget_app_models() {
    sqlx::query("DELETE FROM ai_app_models WHERE tenant_id = $1")
        .bind(tenant_id(&sql().await).await)
        .execute(&sql().await)
        .await
        .unwrap();
}

async fn stored_app_models() -> Vec<(String, String, String)> {
    sqlx::query_as(
        "SELECT app, standard_model, light_model FROM ai_app_models WHERE tenant_id = $1 \
         ORDER BY app",
    )
    .bind(tenant_id(&sql().await).await)
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

/// The tenant's own models (Consumo y topes) as the starting point of a test.
async fn tenant_models() {
    set_settings(true, 5000, "degrade").await;
    sqlx::query(
        "UPDATE ai_tenant_settings SET standard_model = $2, light_model = $3 WHERE tenant_id = $1",
    )
    .bind(tenant_id(&sql().await).await)
    .bind(TENANT_MAIN)
    .bind(TENANT_LIGHT)
    .execute(&sql().await)
    .await
    .unwrap();
}

fn mine() -> Value {
    json!({ "standardModel": ARCONTE_MAIN, "lightModel": ARCONTE_LIGHT })
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn the_app_routes_need_the_models_grant_and_a_known_app() {
    stub::ensure();
    reset_settings().await;
    forget_app_models().await;
    let audit_before = audit().await.len();
    let wanted = "missing capability tool.vantios-models:execute";
    let manager = user_with_exact(&grants(&["setup:manage"])).await;
    for app in ["arconte", "sellium"] {
        for (method, body) in [
            (Method::GET, None),
            (Method::PUT, Some(mine())),
            (Method::DELETE, None),
        ] {
            let res = app_call(method.clone(), app, &manager, body).await;
            assert_eq!(res.status, 403, "{method} {app}: {}", res.body);
            assert_eq!(code_of(&res), "FORBIDDEN");
            assert_eq!(res.body["detail"], wanted, "{method} {app}");
        }
    }
    let token = models_admin().await;
    for method in [Method::GET, Method::DELETE] {
        let res = app_call(method.clone(), "otra", &token, None).await;
        assert_eq!(res.status, 404, "{method}: {}", res.body);
    }
    assert_eq!(
        app_call(Method::PUT, "otra", &token, Some(mine()))
            .await
            .status,
        404
    );
    assert!(stored_app_models().await.is_empty(), "nothing written");
    assert_eq!(audit().await.len(), audit_before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_model_outside_the_catalogue_is_refused_and_stores_nothing() {
    stub::ensure();
    reset_settings().await;
    forget_app_models().await;
    tenant_models().await;
    let token = models_admin().await;
    let audit_before = audit().await.len();
    let refused = app_call(
        Method::PUT,
        "arconte",
        &token,
        Some(json!({ "standardModel": "vendor/otro-modelo", "lightModel": "vendor/no-tools" })),
    )
    .await;
    assert_eq!(refused.status, 400, "{}", refused.body);
    assert_eq!(code_of(&refused), "VALIDATION_ERROR");
    let errors = refused.body["errors"].as_array().unwrap();
    assert_eq!(errors[0]["pointer"], "/standardModel");
    assert_eq!(
        errors[0]["detail"],
        "El modelo principal «vendor/otro-modelo» no está en el catálogo de OpenRouter. Elegí uno de la lista."
    );
    assert_eq!(errors[1]["pointer"], "/lightModel");
    assert!(stored_app_models().await.is_empty());
    assert_eq!(audit().await.len(), audit_before);
    reset_settings().await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn an_app_starts_on_the_tenant_models_saves_its_own_and_goes_back_with_delete() {
    stub::ensure();
    reset_settings().await;
    forget_app_models().await;
    tenant_models().await;
    let token = models_admin().await;
    let actor = sub(&token);
    let audit_before = audit().await.len();

    let start = app_call(Method::GET, "arconte", &token, None).await;
    start.assert_status(200);
    assert_eq!(
        start.body,
        json!({
            "app": "arconte", "custom": false,
            "standardModel": TENANT_MAIN, "lightModel": TENANT_LIGHT,
            "tenantStandardModel": TENANT_MAIN, "tenantLightModel": TENANT_LIGHT,
        })
    );

    let saved = app_call(Method::PUT, "arconte", &token, Some(mine())).await;
    saved.assert_status(200);
    assert_eq!(
        saved.body,
        json!({
            "app": "arconte", "custom": true,
            "standardModel": ARCONTE_MAIN, "lightModel": ARCONTE_LIGHT,
            "tenantStandardModel": TENANT_MAIN, "tenantLightModel": TENANT_LIGHT,
        })
    );
    assert_eq!(
        app_call(Method::GET, "arconte", &token, None).await.body,
        saved.body
    );
    // The other app and the tenant's own models are untouched.
    assert_eq!(
        app_call(Method::GET, "sellium", &token, None).await.body["custom"],
        false
    );
    assert_eq!(
        admin_call(Method::GET, "/models-settings", &token, None)
            .await
            .body,
        json!({ "standardModel": TENANT_MAIN, "lightModel": TENANT_LIGHT })
    );
    assert_eq!(
        stored_app_models().await,
        [(
            "arconte".to_string(),
            ARCONTE_MAIN.to_string(),
            ARCONTE_LIGHT.to_string()
        )]
    );
    let rows = audit().await;
    assert_eq!(rows.len(), audit_before + 1);
    assert_eq!(
        rows.last()
            .map(|r| (r.0.as_str(), r.1.as_str(), r.2.as_str(), r.3)),
        Some(("update", "settings", "vantios-models-arconte", Some(actor)))
    );

    // The same values again change and audit nothing.
    app_call(Method::PUT, "arconte", &token, Some(mine()))
        .await
        .assert_status(200);
    assert_eq!(audit().await.len(), audit_before + 1);

    // DELETE: back to the models of Consumo y topes; a second one changes nothing.
    let back = app_call(Method::DELETE, "arconte", &token, None).await;
    back.assert_status(200);
    assert_eq!(back.body, start.body);
    assert!(stored_app_models().await.is_empty());
    let rows = audit().await;
    assert_eq!(rows.len(), audit_before + 2);
    assert_eq!(
        rows.last().map(|r| (r.0.as_str(), r.2.as_str())),
        Some(("delete", "vantios-models-arconte"))
    );
    app_call(Method::DELETE, "arconte", &token, None)
        .await
        .assert_status(200);
    assert_eq!(audit().await.len(), audit_before + 2);
    reset_settings().await;
}

/// One run in `app` (the chip of the screen it came from); the model that answered.
async fn run_in(token: &str, thread: &str, context: Option<Value>) -> (String, String) {
    let mut body = json!({ "text": "[[S:plain]] hola" });
    if let Some(c) = context {
        body["context"] = c;
    }
    let mut res = reqwest::Client::new()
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
    assert_eq!(res.status(), 200);
    let run = run_id(&res);
    let events = read_events(&mut res, |_| false).await;
    let last = events.last().unwrap();
    assert_eq!(last.event, "RUN_FINISHED", "{:?}", last.data);
    (last.data["model"].as_str().unwrap().to_string(), run)
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_turn_uses_the_model_of_its_app_and_the_tenants_when_the_app_has_none() {
    stub::ensure();
    reset_settings().await;
    forget_app_models().await;
    forget_spent().await;
    tenant_models().await;
    let models = models_admin().await;
    let token = admin().await;
    let base_url = env("TENANCY_BASE_URL");
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let arconte = || Some(json!({ "app": "arconte", "tab": "consola" }));
    let sellium = || Some(json!({ "app": "sellium", "tab": "panel" }));

    // No choice for any app: the tenant's models everywhere.
    let before = stub::count();
    assert_eq!(run_in(&token, &thread, arconte()).await.0, TENANT_MAIN);
    assert_eq!(stub::since(before)[0].model(), TENANT_MAIN);

    app_call(Method::PUT, "arconte", &models, Some(mine()))
        .await
        .assert_status(200);
    let before = stub::count();
    let (model, run) = run_in(&token, &thread, arconte()).await;
    assert_eq!(model, ARCONTE_MAIN);
    assert_eq!(stub::since(before)[0].model(), ARCONTE_MAIN);
    let ledger = ledger_of(&run).await;
    assert_eq!(ledger[0].0, ARCONTE_MAIN);
    // Sellium has no choice: the tenant's model.
    let before = stub::count();
    assert_eq!(run_in(&token, &thread, sellium()).await.0, TENANT_MAIN);
    assert_eq!(stub::since(before)[0].model(), TENANT_MAIN);

    // Both with their own choice: each app its own.
    app_call(
        Method::PUT,
        "sellium",
        &models,
        Some(json!({ "standardModel": "google/gemini-2.5-flash-lite", "lightModel": "vendor/free-model" })),
    )
    .await
    .assert_status(200);
    assert_eq!(
        run_in(&token, &thread, sellium()).await.0,
        "google/gemini-2.5-flash-lite"
    );
    assert_eq!(run_in(&token, &thread, arconte()).await.0, ARCONTE_MAIN);

    // The budget is spent with the degrade policy: the light model of the app answers.
    set_settings(true, 1, "degrade").await;
    spend(10_000).await;
    assert_eq!(run_in(&token, &thread, arconte()).await.0, ARCONTE_LIGHT);
    assert_eq!(
        run_in(&token, &thread, sellium()).await.0,
        "vendor/free-model"
    );
    // Restoring the app puts the tenant's light model back in its degraded turns.
    app_call(Method::DELETE, "arconte", &models, None)
        .await
        .assert_status(200);
    assert_eq!(run_in(&token, &thread, arconte()).await.0, TENANT_LIGHT);
    // The pause policy is the tenant's and unchanged.
    set_settings(true, 1, "pause").await;
    let (_, problem) = refused_run(&thread, 429).await;
    assert_eq!(problem["code"], "VANTIOS_QUOTA_EXHAUSTED");

    forget_spent().await;
    forget_app_models().await;
    reset_settings().await;
}
