//! `GET /api/v1/arconte/runs` and `/runs/{runId}` (TS `arconte.routes.ts:76-100`,
//! `arconte.service.ts:208-267`): the caller's own history, newest first.

use super::*;

async fn make_run(t: &str, models: &[&str]) -> String {
    let res = post_process(t, process_body(models)).await;
    res.assert_status(200);
    res.body["runId"].as_str().unwrap().to_string()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_list_is_newest_first_capped_by_limit_and_has_the_ts_shape() {
    stub::ensure();
    let t = arconte_user().await;
    let mut ids = Vec::new();
    for models in [vec!["ok/a"], vec!["ok/a", "ok/b"], vec!["ok/c"]] {
        ids.push(make_run(&t, &models).await);
    }
    let res = runs(&t, "").await;
    res.assert_status(200);
    let list = res.body["runs"].as_array().unwrap();
    let listed: Vec<&str> = list.iter().map(|r| r["runId"].as_str().unwrap()).collect();
    assert_eq!(listed, [&ids[2], &ids[1], &ids[0]], "newest first");
    let item = &list[1];
    assert_eq!(item["id"], item["runId"]);
    assert_eq!(item["models"], json!(["ok/a", "ok/b"]));
    assert_eq!(item["createdBy"], sub(&t).to_string());
    let ts = item["runTs"].as_str().unwrap();
    assert!(
        ts.ends_with('Z') && ts.len() == 24,
        "ISO-8601 UTC with milliseconds: {ts}"
    );
    let mut keys: Vec<&String> = item.as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(
        keys,
        ["createdBy", "id", "models", "runId", "runTs"],
        "headers only, no results"
    );

    assert_eq!(
        runs(&t, "?limit=2").await.body["runs"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        runs(&t, "?limit=1").await.body["runs"][0]["runId"],
        ids[2].as_str()
    );
    assert_eq!(
        runs(&t, "?limit=50").await.body["runs"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        runs(&t, "?other=1").await.body["runs"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    for bad in [
        "?limit=0",
        "?limit=51",
        "?limit=-1",
        "?limit=2.5",
        "?limit=abc",
        "?limit=",
        "?limit=1&limit=2",
    ] {
        let res = runs(&t, bad).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), ["/limit"], "{bad}");
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_default_page_is_10_runs() {
    stub::ensure();
    let t = arconte_user().await;
    for _ in 0..11 {
        make_run(&t, &["ok/a"]).await;
    }
    assert_eq!(
        runs(&t, "").await.body["runs"].as_array().unwrap().len(),
        10
    );
    assert_eq!(
        runs(&t, "?limit=50").await.body["runs"]
            .as_array()
            .unwrap()
            .len(),
        11
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn the_detail_has_the_run_and_its_results_in_request_order() {
    stub::ensure();
    let t = arconte_user().await;
    let mut body = process_body(&["ok/b", "fail/okfalse", "ok/a"]);
    body["prompt"] = json!("mi prompt");
    body["schemaHint"] = json!("{}");
    let res = post_process(&t, body).await;
    let id = res.body["runId"].as_str().unwrap();
    let detail = run(ACME, &t, id).await;
    detail.assert_status(200);
    let d = &detail.body;
    assert_eq!((&d["id"], &d["runId"]), (&json!(id), &json!(id)));
    assert_eq!(
        (&d["prompt"], &d["schemaHint"]),
        (&json!("mi prompt"), &json!("{}"))
    );
    assert_eq!(d["models"], json!(["ok/b", "fail/okfalse", "ok/a"]));
    assert_eq!(d["createdBy"], sub(&t).to_string());
    assert!(
        d["runTs"].as_str().unwrap().ends_with('Z')
            && d["createdAt"].as_str().unwrap().ends_with('Z')
    );
    let rs = d["results"].as_array().unwrap();
    assert_eq!(
        rs.iter()
            .map(|r| r["model"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["ok/b", "fail/okfalse", "ok/a"]
    );
    assert_eq!(
        rs[0]["response"]["model"], "ok/b",
        "the stored documento, parsed"
    );
    assert_eq!(
        (
            &rs[0]["latencyMs"],
            &rs[0]["promptTokens"],
            &rs[0]["completionTokens"]
        ),
        (
            &res.body["results"][0]["procesamiento"]["latencia_ms"],
            &json!(120),
            &json!(30)
        )
    );
    assert!(rs[0]["latencyMs"].is_i64(), "{}", rs[0]);
    assert_eq!(rs[0]["costUsd"], "0.00120000");
    assert_eq!(
        (&rs[0]["isError"], &rs[0]["error"]),
        (&json!(false), &Value::Null)
    );
    assert_eq!(
        (&rs[1]["response"], &rs[1]["isError"], &rs[1]["costUsd"]),
        (&Value::Null, &json!(true), &Value::Null)
    );
    assert_eq!(
        rs[1]["latencyMs"],
        res.body["results"][1]["procesamiento"]["latencia_ms"]
    );
    assert!(rs[1]["latencyMs"].is_i64(), "{}", rs[1]);
    assert!(Uuid::parse_str(rs[0]["resultId"].as_str().unwrap()).is_ok());
    assert!(rs[0]["createdAt"].as_str().unwrap().ends_with('Z'));
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, OPENROUTER_STUB_ADDR and TENANCY_ADMIN_DATABASE_URL"]
async fn another_user_another_tenant_and_a_bad_id_all_get_the_same_404() {
    stub::ensure();
    let t = arconte_user().await;
    let id = make_run(&t, &["ok/a"]).await;
    let colleague = arconte_user().await; // same tenant, also licensed and allowed
    let admin_token = admin(ACME).await; // setup:manage does not widen it: creator only
    let globex_admin = admin(GLOBEX).await; // another tenant with the licence
    let unknown = Uuid::now_v7().to_string();

    let mut bodies = Vec::new();
    for (host, token, target) in [
        (ACME, &colleague, id.as_str()),
        (ACME, &admin_token, id.as_str()),
        (GLOBEX, &globex_admin, id.as_str()),
        (ACME, &t, unknown.as_str()),
        (ACME, &t, "not-a-uuid"),
    ] {
        let res = run(host, token, target).await;
        res.assert_problem(404, "ARCONTE_RUN_NOT_FOUND");
        assert_eq!(res.body["detail"], "Run not found");
        bodies.push(res.body["detail"].clone());
    }
    run(ACME, &t, &id).await.assert_status(200);

    // Histories are separate too: nobody else lists it.
    for (host, token) in [
        (ACME, &colleague),
        (ACME, &admin_token),
        (GLOBEX, &globex_admin),
    ] {
        let list = call(
            Method::GET,
            host,
            &format!("{API}/runs?limit=50"),
            Some(token),
            None,
        )
        .await;
        let listed: Vec<&str> = list.body["runs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["runId"].as_str().unwrap())
            .collect();
        assert!(!listed.contains(&id.as_str()), "{host}: {listed:?}");
    }
}
