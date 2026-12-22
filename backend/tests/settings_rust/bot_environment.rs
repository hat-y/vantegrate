//! The bot environment routes (T70, S41, ADR-0001 D57): default `prod`, write and read back, the
//! `setup:manage` gate, validation, and the audit row (a change only).

use super::*;

const ENV_PATH: &str = "/api/v1/admin/settings/bot-environment";

async fn stored_env(slug: &str) -> Option<String> {
    let pool = sql().await;
    sqlx::query_scalar("SELECT bot_environment FROM tenant_settings WHERE tenant_id = $1")
        .bind(tenant_id(&pool, slug).await)
        .fetch_optional(&pool)
        .await
        .unwrap()
}

async fn get_env(host: &str, token: &str) -> String {
    let res = call(Method::GET, host, ENV_PATH, Some(token), None).await;
    res.assert_status(200);
    res.body["environment"].as_str().unwrap().to_string()
}

async fn put_env(host: &str, token: &str, environment: &str) -> Res {
    let body = json!({ "environment": environment });
    call(Method::PUT, host, ENV_PATH, Some(token), Some(body)).await
}

/// What a tenant had (settings row and bot environment); `restore` puts both back. `force`
/// recreates rows with the column default, so the environment is written back afterwards.
struct SavedEnv {
    saved: Saved,
    environment: Option<String>,
}

impl SavedEnv {
    async fn of(slug: &'static str) -> Self {
        SavedEnv {
            saved: Saved::of(slug).await,
            environment: stored_env(slug).await,
        }
    }

    async fn restore(self, slug: &str) {
        self.saved.restore().await;
        if let Some(env) = &self.environment {
            let pool = sql().await;
            sqlx::query("UPDATE tenant_settings SET bot_environment = $2 WHERE tenant_id = $1")
                .bind(tenant_id(&pool, slug).await)
                .bind(env)
                .execute(&pool)
                .await
                .unwrap();
        }
        assert_eq!(stored_env(slug).await, self.environment, "{slug} restored");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_tenant_without_a_settings_row_reads_prod() {
    let saved = SavedEnv::of("acme").await;
    force("acme", None).await;
    let h = host("acme");
    let t = admin(&h).await;
    let res = call(Method::GET, &h, ENV_PATH, Some(&t), None).await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "environment": "prod" }));
    assert_eq!(stored_env("acme").await, None, "a read stores nothing");
    saved.restore("acme").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn put_dev_then_get_dev_and_the_currency_is_untouched() {
    let saved = SavedEnv::of("acme").await;
    force("acme", Some("USD")).await;
    let h = host("acme");
    let t = admin(&h).await;
    let res = put_env(&h, &t, "dev").await;
    res.assert_status(200);
    assert_eq!(res.body, json!({ "environment": "dev" }));
    assert_eq!(get_env(&h, &t).await, "dev");
    assert_eq!(stored_env("acme").await.as_deref(), Some("dev"));
    assert_eq!(get_currency(&h, &t).await, "USD");
    put_env(&h, &t, "stage-2_b").await.assert_status(200);
    assert_eq!(get_env(&h, &t).await, "stage-2_b");
    // a tenant without a row gets one on its first change
    force("acme", None).await;
    put_env(&h, &t, "dev").await.assert_status(200);
    assert_eq!(get_env(&h, &t).await, "dev");
    assert_eq!(get_currency(&h, &t).await, "ARS");
    saved.restore("acme").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn without_setup_manage_both_routes_are_refused_and_nothing_is_stored() {
    let saved = SavedEnv::of("acme").await;
    force("acme", Some("ARS")).await;
    let h = host("acme");
    let a_token = admin(&h).await;
    let audit_before = audit_rows_for("acme", "bot_environment").await.len();
    let user = plain_user(&h, &a_token).await;
    call(Method::GET, &h, ENV_PATH, Some(&user), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    put_env(&h, &user, "dev")
        .await
        .assert_problem(403, "FORBIDDEN");
    call(Method::GET, &h, ENV_PATH, None, None)
        .await
        .assert_problem(401, "UNAUTHORIZED");
    let body = json!({ "environment": "dev" });
    call(Method::PUT, &h, ENV_PATH, None, Some(body))
        .await
        .assert_problem(401, "UNAUTHORIZED");
    assert_eq!(stored_env("acme").await.as_deref(), Some("prod"));
    assert_eq!(
        audit_rows_for("acme", "bot_environment").await.len(),
        audit_before
    );
    saved.restore("acme").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn an_invalid_environment_is_a_400_and_nothing_is_stored() {
    let saved = SavedEnv::of("acme").await;
    force("acme", Some("ARS")).await;
    let h = host("acme");
    let t = admin(&h).await;
    let audit_before = audit_rows_for("acme", "bot_environment").await.len();
    for body in [
        json!({ "environment": "Dev" }),
        json!({ "environment": "" }),
        json!({ "environment": "a b" }),
        json!({ "environment": "dev!" }),
        json!({ "environment": "a".repeat(33) }),
        json!({ "environment": null }),
        json!({ "environment": 5 }),
        json!({}),
        json!({ "environment": "dev", "extra": true }),
        json!({ "currency": "USD" }),
        json!([]),
    ] {
        let res = call(Method::PUT, &h, ENV_PATH, Some(&t), Some(body.clone())).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.body["errors"].as_array().is_some_and(|e| !e.is_empty()),
            "{body}: {}",
            res.body
        );
    }
    let bad = put_env(&h, &t, "Dev").await;
    assert_eq!(
        bad.body["errors"][0]["pointer"], "/environment",
        "{}",
        bad.body
    );
    // the longest accepted value is exactly 32 characters
    put_env(&h, &t, &"a".repeat(32)).await.assert_status(200);
    put_env(&h, &t, "prod").await.assert_status(200);
    assert_eq!(stored_env("acme").await.as_deref(), Some("prod"));
    assert_eq!(get_env(&h, &t).await, "prod");
    // only the two accepted writes above were audited
    assert_eq!(
        audit_rows_for("acme", "bot_environment").await.len(),
        audit_before + 2
    );
    saved.restore("acme").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn a_change_writes_one_audit_row_and_a_no_op_writes_none() {
    let saved = SavedEnv::of("acme").await;
    force("acme", None).await;
    let h = host("acme");
    let t = admin(&h).await;
    let actor = sub(&t);
    let base = audit_rows_for("acme", "bot_environment").await.len();

    put_env(&h, &t, "dev").await.assert_status(200);
    let rows = audit_rows_for("acme", "bot_environment").await;
    assert_eq!(rows.len(), base + 1, "first change");
    let last = rows.last().unwrap().clone();
    assert_eq!(last.action, "update");
    assert_eq!(
        last.before,
        Some(json!({ "environment": "prod" })),
        "before = the effective default"
    );
    assert_eq!(last.after, Some(json!({ "environment": "dev" })));
    assert_eq!(last.actor, Some(actor));

    put_env(&h, &t, "dev").await.assert_status(200);
    assert_eq!(
        audit_rows_for("acme", "bot_environment").await.len(),
        base + 1,
        "no-op PUT"
    );

    put_env(&h, &t, "prod").await.assert_status(200);
    let rows = audit_rows_for("acme", "bot_environment").await;
    assert_eq!(rows.len(), base + 2, "second change");
    let last = rows.last().unwrap().clone();
    assert_eq!(last.before, Some(json!({ "environment": "dev" })));
    assert_eq!(last.after, Some(json!({ "environment": "prod" })));

    // choosing prod on a tenant that never chose is a no-op too: no row, no audit
    force("acme", None).await;
    let before_noop = audit_rows_for("acme", "bot_environment").await.len();
    put_env(&h, &t, "prod").await.assert_status(200);
    assert_eq!(
        audit_rows_for("acme", "bot_environment").await.len(),
        before_noop
    );
    assert_eq!(stored_env("acme").await, None);
    // and the currency audit never saw any of it
    assert_eq!(
        audit_rows("acme").await.len(),
        audit_rows_for("acme", "default_currency").await.len()
    );
    saved.restore("acme").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn each_tenant_has_its_own_environment() {
    let (sa, sg) = (SavedEnv::of("acme").await, SavedEnv::of("globex").await);
    force("acme", None).await;
    force("globex", None).await;
    let (ha, hg) = (host("acme"), host("globex"));
    let (ta, tg) = (admin(&ha).await, admin(&hg).await);
    put_env(&ha, &ta, "dev").await.assert_status(200);
    assert_eq!(get_env(&ha, &ta).await, "dev");
    assert_eq!(get_env(&hg, &tg).await, "prod", "globex unaffected");
    call(Method::GET, &hg, ENV_PATH, Some(&ta), None)
        .await
        .assert_status(401);
    sa.restore("acme").await;
    sg.restore("globex").await;
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL, CONTRACT_USERNAME, CONTRACT_PASSWORD"]
async fn writing_the_environment_needs_its_grant_besides_setup_manage() {
    use crate::setup_user::{drop_sets_of, user_with};
    let saved = SavedEnv::of("acme").await;
    force("acme", Some("ARS")).await;
    let h = host("acme");
    let a_token = admin(&h).await;
    let without = user_with(&h, &a_token, &["setup:manage"]).await;
    let grant_only = user_with(&h, &a_token, &["tool.bot-environment:execute"]).await;
    let both = user_with(
        &h,
        &a_token,
        &["setup:manage", "tool.bot-environment:execute"],
    )
    .await;
    let audit_before = audit_rows_for("acme", "bot_environment").await.len();

    let res = put_env(&h, &without.token, "dev").await;
    res.assert_problem(403, "FORBIDDEN");
    assert_eq!(
        res.body["detail"],
        "missing capability tool.bot-environment:execute"
    );
    let res = put_env(&h, &grant_only.token, "dev").await;
    res.assert_problem(403, "FORBIDDEN");
    assert_eq!(res.body["detail"], "missing capability setup:manage");
    assert_eq!(stored_env("acme").await.as_deref(), Some("prod"));
    assert_eq!(
        audit_rows_for("acme", "bot_environment").await.len(),
        audit_before,
        "a refusal writes nothing"
    );

    // Reads are unchanged, and the other settings keep asking `setup:manage` only.
    assert_eq!(get_env(&h, &without.token).await, "prod");
    put_currency(&h, &without.token, "USD")
        .await
        .assert_status(200);

    put_env(&h, &both.token, "dev").await.assert_status(200);
    assert_eq!(get_env(&h, &a_token).await, "dev");
    assert_eq!(
        audit_rows_for("acme", "bot_environment").await.len(),
        audit_before + 1
    );

    drop_sets_of(&sql().await, &[&without, &grant_only, &both]).await;
    saved.restore("acme").await;
}
