//! Burst limit of VantiOS runs (per tenant and person, default 20 a minute) over the main server.

use super::*;

/// The server's default `VANTIOS_RUNS_MAX`.
const RUNS_MAX: usize = 20;

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and OPENROUTER_STUB_ADDR"]
async fn a_burst_of_runs_is_refused_for_that_person_only_and_stores_nothing() {
    stub::ensure();
    reset_settings().await;
    let base_url = env("TENANCY_BASE_URL");
    let token = user_with(&[]).await;
    let other = user_with(&[]).await;
    let thread = new_thread(&base_url, ACME, &token, None).await;
    let runs = format!("/api/v1/ai/threads/{thread}/runs");
    let body = json!({ "text": "[[S:plain]] hola" });

    for i in 0..RUNS_MAX {
        let res = post_raw(&base_url, &token, &runs, &body).await;
        assert_eq!(res.status(), 200, "run {i}");
        res.bytes().await.unwrap();
    }
    let pool = sql().await;
    let messages = || async {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM ai_messages WHERE thread_id = $1")
            .bind(Uuid::parse_str(&thread).unwrap())
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let spent = || async {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM ai_usage_ledger WHERE user_id = $1")
            .bind(sub(&token))
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let before = (messages().await, spent().await, stub::count());

    let res = post_raw(&base_url, &token, &runs, &body).await;
    assert_eq!(res.status(), 429);
    let retry: u64 = res.headers()["retry-after"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=60).contains(&retry), "{retry}");
    let problem: Value = res.json().await.unwrap();
    assert_eq!(problem["code"], "RATE_LIMITED", "{problem}");
    assert_eq!((messages().await, spent().await, stub::count()), before);

    let thread = new_thread(&base_url, ACME, &other, None).await;
    let runs = format!("/api/v1/ai/threads/{thread}/runs");
    let res = post_raw(&base_url, &other, &runs, &body).await;
    assert_eq!(res.status(), 200, "another person is not limited");
    res.bytes().await.unwrap();
}

async fn post_raw(base_url: &str, token: &str, path: &str, body: &Value) -> Response {
    reqwest::Client::new()
        .post(format!("{}{path}", base_url.trim_end_matches('/')))
        .header("host", ACME)
        .bearer_auth(token)
        .json(body)
        .send()
        .await
        .unwrap()
}
