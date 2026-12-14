//! VantiOS permissions (T7, S4): every `/api/v1/ai/*` route needs the tenant's `vantios` licence
//! AND the user's `tool.vantios:execute`, checked before any data is read. `/me` lists the four
//! VantiOS tool grants for the administrator.

use super::*;

const AI: &str = "/api/v1/ai";

fn problem_code(res: &Res) -> &str {
    res.body["code"].as_str().unwrap_or_default()
}

async fn threads_of(user: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM ai_threads WHERE user_id = $1")
        .bind(user)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn without_the_vantios_grant_every_ai_route_is_a_403_before_any_data_is_touched() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let owner = admin().await;
    let thread = new_thread(&base_url, ACME, &owner, None).await;
    // Reads documents (so it is not an empty user) but may not use VantiOS.
    let token = user_with_exact(&["arconte_documents:read".to_string()]).await;
    let before = stub::count();

    let created = call(
        Method::POST,
        ACME,
        &format!("{AI}/threads"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(created.status, 403, "{}", created.body);
    assert_eq!(problem_code(&created), "FORBIDDEN");
    assert_eq!(
        created.body["detail"],
        "missing capability tool.vantios:execute"
    );
    assert_eq!(threads_of(sub(&token)).await, 0, "nothing was stored");

    // The owner's real thread answers 403, not 404: the gate runs before the lookup.
    let read = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads/{thread}"),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(
        (read.status.as_u16(), problem_code(&read)),
        (403, "FORBIDDEN")
    );

    let run = post_run(&base_url, ACME, &token, &thread, "hola", None).await;
    assert_eq!(run.status(), 403);
    assert!(
        run.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("application/problem+json")
    );
    // An empty text would be a 400 once past the gate: the gate comes first.
    let blank = post_run(&base_url, ACME, &token, &thread, "   ", None).await;
    assert_eq!(blank.status(), 403);

    let replay = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads/{thread}/runs/{}", Uuid::now_v7()),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(
        (replay.status.as_u16(), problem_code(&replay)),
        (403, "FORBIDDEN")
    );

    for verb in ["confirm", "reject"] {
        let res = call(
            Method::POST,
            ACME,
            &format!("{AI}/actions/{}/{verb}", Uuid::now_v7()),
            Some(&token),
            None,
        )
        .await;
        assert_eq!(
            (res.status.as_u16(), problem_code(&res)),
            (403, "FORBIDDEN"),
            "{verb}"
        );
    }
    assert_eq!(stub::count(), before, "no model call was made");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn with_the_vantios_grant_the_same_user_creates_reads_and_runs() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let token = user_with_exact(&[USE.to_string()]).await;
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let read = call(
        Method::GET,
        ACME,
        &format!("{AI}/threads/{thread}"),
        Some(&token),
        None,
    )
    .await;
    read.assert_status(200);
    let mut run = post_run(&base_url, ACME, &token, &thread, "[[S:plain]] hola", None).await;
    assert_eq!(run.status(), 200);
    let events = read_events(&mut run, |_| false).await;
    assert_eq!(events.last().unwrap().event, "RUN_FINISHED");
    // Another module-only grant does not stand in for it: only a rejected id is a 404 now.
    let unknown = call(
        Method::POST,
        ACME,
        &format!("{AI}/actions/{}/reject", Uuid::now_v7()),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(unknown.status, 404, "{}", unknown.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_tenant_without_the_licence_is_still_403_module_not_licensed_even_with_the_grant() {
    let pool = sql().await;
    let tenant = tenant_id(&pool).await;
    let token = admin().await;
    sqlx::query("DELETE FROM tenant_modules WHERE tenant_id = $1 AND module_key = 'vantios'")
        .bind(tenant)
        .execute(&pool)
        .await
        .unwrap();
    let created = call(
        Method::POST,
        ACME,
        &format!("{AI}/threads"),
        Some(&token),
        None,
    )
    .await;
    // Restore before asserting, so a failure cannot leave acme unlicensed.
    sqlx::query(
        "INSERT INTO tenant_modules (tenant_id, module_key) VALUES ($1, 'vantios') \
         ON CONFLICT DO NOTHING",
    )
    .bind(tenant)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(created.status, 403, "{}", created.body);
    assert_eq!(problem_code(&created), "MODULE_NOT_LICENSED");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn me_lists_the_four_vantios_grants_for_the_admin_and_only_the_held_ones_for_others() {
    let admin_me = call(
        Method::GET,
        ACME,
        "/api/v1/auth/me",
        Some(&admin().await),
        None,
    )
    .await;
    admin_me.assert_status(200);
    let perms: Vec<&str> = admin_me.body["user"]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect();
    for key in [
        "tool.vantios:execute",
        "tool.vantios-attachments:execute",
        "tool.vantios-voice:execute",
        "tool.vantios-usage:execute",
    ] {
        assert!(perms.contains(&key), "{key} missing from {perms:?}");
    }

    let user = user_with_exact(&[USE.to_string()]).await;
    let me = call(Method::GET, ACME, "/api/v1/auth/me", Some(&user), None).await;
    me.assert_status(200);
    let perms: Vec<&str> = me.body["user"]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap())
        .collect();
    assert_eq!(perms, ["tool.vantios:execute"]);
}
