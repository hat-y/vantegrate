//! Saved list views (T10d2, S2, S28, S29, ADR-0001 D33): per-user views of an object with one
//! default, `ETag`/`If-Match` on the view version, object `read` capability, field-level security
//! on what a view may name and on what a response shows, strict 422 validation that stores nothing.

use super::*;

/// A response plus its `ETag` header.
struct Sent {
    res: Res,
    etag: Option<String>,
}

async fn send(
    method: Method,
    host: &str,
    path: &str,
    token: &str,
    if_match: Option<&str>,
    body: Option<Value>,
) -> Sent {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    let mut b = client
        .request(method, url)
        .header("host", host)
        .bearer_auth(token);
    if let Some(tag) = if_match {
        b = b.header("if-match", tag);
    }
    if let Some(j) = body {
        b = b.json(&j);
    }
    let r = b.send().await.unwrap();
    let status = r.status();
    let header = |name: &str| {
        r.headers()
            .get(name)
            .map(|v| v.to_str().unwrap().to_string())
    };
    let content_type = header("content-type").unwrap_or_default();
    let etag = header("etag");
    let text = r.text().await.unwrap();
    let body = serde_json::from_str(&text).unwrap_or(Value::Null);
    Sent {
        res: Res {
            status,
            content_type,
            body,
        },
        etag,
    }
}

struct Fx {
    host: String,
    admin: String,
    obj: Value,
    /// Object `read`; Name read, A read, Qty edit, B nothing.
    user: String,
}

fn schema() -> Vec<Value> {
    let f = |name: &str, kind: &str| json!({ "apiName": name, "label": name, "kind": kind, "config": {} });
    vec![f("A", "text"), f("B", "text"), f("Qty", "number")]
}

async fn fixture() -> Fx {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &schema()).await;
    let user = viewer(&host, &admin, &obj).await;
    Fx {
        host,
        admin,
        obj,
        user,
    }
}

async fn viewer(host: &str, admin: &str, obj: &Value) -> String {
    let token = new_user(host, admin).await;
    let res = resource(obj);
    let grants = [
        format!("{res}:read"),
        format!("{res}.Name:read"),
        format!("{res}.A:read"),
        format!("{res}.Qty:edit"),
    ];
    grant(host, admin, &token, &grants).await;
    token
}

fn views(fx: &Fx) -> String {
    format!("/api/v1/objects/{}/views", stored(&fx.obj))
}

async fn post(fx: &Fx, token: &str, body: Value) -> Sent {
    send(Method::POST, &fx.host, &views(fx), token, None, Some(body)).await
}

async fn patch_view(fx: &Fx, token: &str, id: &str, tag: Option<&str>, body: Value) -> Sent {
    let path = format!("{}/{id}", views(fx));
    send(Method::PATCH, &fx.host, &path, token, tag, Some(body)).await
}

async fn delete_view(fx: &Fx, token: &str, id: &str, tag: Option<&str>) -> Sent {
    let path = format!("{}/{id}", views(fx));
    send(Method::DELETE, &fx.host, &path, token, tag, None).await
}

async fn listed(fx: &Fx, token: &str) -> Vec<Value> {
    let sent = send(Method::GET, &fx.host, &views(fx), token, None, None).await;
    sent.res.assert_status(200);
    sent.res.body["items"].as_array().unwrap().clone()
}

fn summary(items: &[Value]) -> Vec<(String, bool, i64)> {
    items
        .iter()
        .map(|v| {
            (
                v["id"].as_str().unwrap().to_string(),
                v["isDefault"].as_bool().unwrap(),
                v["version"].as_i64().unwrap(),
            )
        })
        .collect()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn views_are_created_listed_patched_and_deleted_with_one_default_and_etags() {
    let fx = fixture().await;
    let api = stored(&fx.obj);

    // Defaults; the ETag is the version in quotes.
    let first = post(&fx, &fx.user, json!({})).await;
    first.res.assert_status(201);
    assert_eq!(first.etag.as_deref(), Some("\"1\""));
    let b = &first.res.body;
    let first_id = b["id"].as_str().unwrap().to_string();
    assert_eq!(b["userId"], sub(&fx.user).to_string());
    assert_eq!(b["objectApiName"], api);
    assert_eq!(b["columns"], json!([]));
    assert_eq!(b["filters"], json!({ "logic": "and", "clauses": [] }));
    assert_eq!(b["sort"], json!([]));
    assert_eq!(
        (b["density"].clone(), b["pageSize"].clone()),
        (json!("comfortable"), json!(20))
    );
    assert_eq!(
        (b["isDefault"].clone(), b["version"].clone()),
        (json!(false), json!(1))
    );

    // Every member; a flat filter list is stored and returned as an `and` tree; stored and
    // payload field names are both accepted.
    let full = json!({
        "columns": ["Name", "A", "Qty__c"],
        "filters": [{ "field": "Qty", "operator": "between", "value": [1, 9] }, { "field": "A", "operator": "null" }],
        "sort": [{ "field": "Qty", "direction": "desc" }],
        "density": "compact",
        "page_size": 50,
        "is_default": true
    });
    let second = post(&fx, &fx.user, full).await;
    second.res.assert_status(201);
    let b = &second.res.body;
    let second_id = b["id"].as_str().unwrap().to_string();
    assert_eq!(b["columns"], json!(["Name", "A", "Qty__c"]));
    assert_eq!(
        b["filters"],
        json!({ "logic": "and", "clauses": [
            { "field": "Qty", "operator": "between", "value": [1, 9] },
            { "field": "A", "operator": "null", "value": null }
        ] })
    );
    assert_eq!(b["sort"], json!([{ "field": "Qty", "direction": "desc" }]));
    assert_eq!(
        (b["density"].clone(), b["pageSize"].clone()),
        (json!("compact"), json!(50))
    );
    assert_eq!(b["isDefault"], true);

    // Last change first.
    let items = listed(&fx, &fx.user).await;
    assert_eq!(
        summary(&items),
        [(second_id.clone(), true, 1), (first_id.clone(), false, 1)]
    );

    // Making the first one the default demotes the second (its version moves too); only the given
    // members change.
    let patched = patch_view(
        &fx,
        &fx.user,
        &first_id,
        None,
        json!({ "is_default": true }),
    )
    .await;
    patched.res.assert_status(200);
    assert_eq!(patched.etag.as_deref(), Some("\"2\""));
    assert_eq!(patched.res.body["density"], "comfortable");
    // Both changed in the same transaction (same `updatedAt`): the newer id comes first.
    let items = listed(&fx, &fx.user).await;
    assert_eq!(
        summary(&items),
        [(second_id.clone(), false, 2), (first_id.clone(), true, 2)]
    );

    // Tree filters with one nested group are kept as sent.
    let tree = json!({ "logic": "or", "clauses": [
        { "field": "A", "operator": "eq", "value": "x" },
        { "logic": "and", "clauses": [{ "field": "Qty", "operator": "gte", "value": 3 }] }
    ] });
    let patched = patch_view(
        &fx,
        &fx.user,
        &second_id,
        None,
        json!({ "filters": tree.clone() }),
    )
    .await;
    patched.res.assert_status(200);
    assert_eq!(patched.res.body["filters"], tree);
    assert_eq!(patched.res.body["columns"], json!(["Name", "A", "Qty__c"]));

    // Delete: 204 with no body, gone from the list, a second delete is 404.
    let gone = delete_view(&fx, &fx.user, &first_id, None).await;
    gone.res.assert_status(204);
    assert_eq!(gone.res.body, Value::Null);
    assert_eq!(
        summary(&listed(&fx, &fx.user).await),
        [(second_id, false, 3)]
    );
    delete_view(&fx, &fx.user, &first_id, None)
        .await
        .res
        .assert_problem(404, "VIEW_PREFERENCE_NOT_FOUND");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn if_match_must_name_the_current_version_and_a_stale_write_changes_nothing() {
    let fx = fixture().await;
    let made = post(&fx, &fx.user, json!({ "page_size": 30 })).await;
    let id = made.res.body["id"].as_str().unwrap().to_string();
    let ok = patch_view(
        &fx,
        &fx.user,
        &id,
        Some("\"1\""),
        json!({ "page_size": 40 }),
    )
    .await;
    ok.res.assert_status(200);
    assert_eq!(ok.etag.as_deref(), Some("\"2\""));

    // Stale, weak, malformed and unknown tags never match: 412 and the view is unchanged.
    for tag in ["\"1\"", "W/\"2\"", "2", "\"3\", \"4\"", ""] {
        let res = patch_view(&fx, &fx.user, &id, Some(tag), json!({ "page_size": 99 })).await;
        res.res.assert_problem(412, "PRECONDITION_FAILED");
        let res = delete_view(&fx, &fx.user, &id, Some(tag)).await;
        res.res.assert_problem(412, "PRECONDITION_FAILED");
    }
    let items = listed(&fx, &fx.user).await;
    assert_eq!(items[0]["pageSize"], 40);
    assert_eq!(items[0]["version"], 2);

    // A list that contains the current tag, and `*`, match.
    let ok = patch_view(
        &fx,
        &fx.user,
        &id,
        Some("\"9\", \"2\""),
        json!({ "page_size": 10 }),
    )
    .await;
    ok.res.assert_status(200);
    delete_view(&fx, &fx.user, &id, Some("*"))
        .await
        .res
        .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn a_view_belongs_to_its_user_and_object_and_needs_object_read() {
    let fx = fixture().await;
    let made = post(&fx, &fx.user, json!({ "is_default": true })).await;
    let id = made.res.body["id"].as_str().unwrap().to_string();

    // Another user with the same access: sees none of it and cannot touch it (404, not 403);
    // their own default does not demote the first user's.
    let other = viewer(&fx.host, &fx.admin, &fx.obj).await;
    assert!(listed(&fx, &other).await.is_empty());
    patch_view(&fx, &other, &id, None, json!({ "page_size": 10 }))
        .await
        .res
        .assert_problem(404, "VIEW_PREFERENCE_NOT_FOUND");
    delete_view(&fx, &other, &id, None)
        .await
        .res
        .assert_problem(404, "VIEW_PREFERENCE_NOT_FOUND");
    post(&fx, &other, json!({ "is_default": true }))
        .await
        .res
        .assert_status(201);
    assert_eq!(
        summary(&listed(&fx, &fx.user).await),
        [(id.clone(), true, 1)]
    );

    // The same id under another object, or a malformed id: 404.
    let path = format!("/api/v1/objects/Customer/views/{id}");
    let admin_res = send(
        Method::PATCH,
        &fx.host,
        &path,
        &fx.admin,
        None,
        Some(json!({ "page_size": 10 })),
    )
    .await;
    admin_res
        .res
        .assert_problem(404, "VIEW_PREFERENCE_NOT_FOUND");
    for bad in [
        "nope",
        "00000000-0000-0000-0000-00000000000g",
        &Uuid::now_v7().to_string(),
    ] {
        patch_view(&fx, &fx.user, bad, None, json!({ "page_size": 10 }))
            .await
            .res
            .assert_problem(404, "VIEW_PREFERENCE_NOT_FOUND");
    }

    // Unknown object 404; without `read` on the object 403 on every route.
    let res = send(
        Method::GET,
        &fx.host,
        "/api/v1/objects/Nope__c/views",
        &fx.user,
        None,
        None,
    )
    .await;
    res.res.assert_problem(404, "OBJECT_NOT_FOUND");
    let blind = new_user(&fx.host, &fx.admin).await;
    let one = format!("{}/{id}", views(&fx));
    for (method, path, body) in [
        (Method::GET, views(&fx), None),
        (Method::POST, views(&fx), Some(json!({}))),
        (Method::PATCH, one.clone(), Some(json!({ "page_size": 10 }))),
        (Method::DELETE, one, None),
    ] {
        let res = send(method.clone(), &fx.host, &path, &blind, None, body).await;
        res.res.assert_problem(403, "FORBIDDEN");
    }
    assert_eq!(summary(&listed(&fx, &fx.user).await), [(id, true, 1)]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn invalid_views_are_422_with_pointers_and_store_nothing() {
    let fx = fixture().await;
    let many: Vec<String> = (0..51).map(|i| format!("C{i}")).collect();
    let leaf = |f: &str, op: &str, v: Value| json!({ "field": f, "operator": op, "value": v });
    let cases: Vec<(Value, &str, Vec<&str>)> = vec![
        (
            json!({ "userId": "x", "page_size": 10 }),
            "VIEW_VALUE_INVALID",
            vec!["/userId"],
        ),
        (
            json!({ "page_size": 9 }),
            "VIEW_VALUE_INVALID",
            vec!["/page_size"],
        ),
        (
            json!({ "page_size": 101 }),
            "VIEW_VALUE_INVALID",
            vec!["/page_size"],
        ),
        (
            json!({ "page_size": 20.5 }),
            "VIEW_VALUE_INVALID",
            vec!["/page_size"],
        ),
        (
            json!({ "density": "cozy" }),
            "VIEW_VALUE_INVALID",
            vec!["/density"],
        ),
        (
            json!({ "is_default": "yes" }),
            "VIEW_VALUE_INVALID",
            vec!["/is_default"],
        ),
        (
            json!({ "columns": "Name" }),
            "VIEW_VALUE_INVALID",
            vec!["/columns"],
        ),
        (
            json!({ "columns": ["A", "A__c"] }),
            "VIEW_VALUE_INVALID",
            vec!["/columns/1"],
        ),
        (
            json!({ "columns": many }),
            "VIEW_VALUE_INVALID",
            vec!["/columns"],
        ),
        (
            json!({ "columns": ["", 3] }),
            "VIEW_VALUE_INVALID",
            vec!["/columns/0", "/columns/1"],
        ),
        (
            json!({ "sort": [{ "field": "A", "direction": "up" }] }),
            "VIEW_VALUE_INVALID",
            vec!["/sort/0/direction"],
        ),
        (
            json!({ "sort": [{ "field": "A", "direction": "asc", "x": 1 }] }),
            "VIEW_VALUE_INVALID",
            vec!["/sort/0/x"],
        ),
        (
            json!({ "sort": vec![json!({ "field": "A", "direction": "asc" }); 6] }),
            "VIEW_VALUE_INVALID",
            vec!["/sort"],
        ),
        (
            json!({ "filters": "A" }),
            "VIEW_VALUE_INVALID",
            vec!["/filters"],
        ),
        (
            json!({ "filters": [leaf("A", "foo", json!(1))] }),
            "VIEW_VALUE_INVALID",
            vec!["/filters/0/operator"],
        ),
        (
            json!({ "filters": [leaf("Qty", "in", json!(3))] }),
            "VIEW_VALUE_INVALID",
            vec!["/filters/0/value"],
        ),
        (
            json!({ "filters": { "logic": "xor", "clauses": [] } }),
            "VIEW_VALUE_INVALID",
            vec!["/filters/logic"],
        ),
        (
            json!({ "filters": { "logic": "and", "clauses": [{ "logic": "or", "clauses": [{ "logic": "and", "clauses": [] }] }] } }),
            "VIEW_VALUE_INVALID",
            vec!["/filters/clauses/0/clauses/0"],
        ),
        (
            json!({ "filters": vec![leaf("A", "eq", json!("x")); 21] }),
            "VIEW_VALUE_INVALID",
            vec!["/filters"],
        ),
        // Unknown and unreadable fields are the same answer (no existence leak, S28).
        (
            json!({ "columns": ["Nope"] }),
            "VIEW_FIELD_UNKNOWN",
            vec!["/columns/0"],
        ),
        (
            json!({ "columns": ["B"] }),
            "VIEW_FIELD_UNKNOWN",
            vec!["/columns/0"],
        ),
        (
            json!({ "sort": [{ "field": "B", "direction": "asc" }] }),
            "VIEW_FIELD_UNKNOWN",
            vec!["/sort/0/field"],
        ),
        (
            json!({ "filters": [leaf("B", "eq", json!("x"))] }),
            "VIEW_FIELD_UNKNOWN",
            vec!["/filters/0/field"],
        ),
        (
            json!({ "filters": [leaf("Qty", "like", json!("1%"))] }),
            "VIEW_OPERATOR_UNSUPPORTED",
            vec!["/filters/0/operator"],
        ),
        (
            json!({ "filters": [leaf("A", "gt", json!("a"))] }),
            "VIEW_OPERATOR_UNSUPPORTED",
            vec!["/filters/0/operator"],
        ),
    ];
    let made = post(&fx, &fx.user, json!({ "page_size": 30 })).await;
    let id = made.res.body["id"].as_str().unwrap().to_string();
    for (body, code, pointers) in &cases {
        let res = post(&fx, &fx.user, body.clone()).await;
        res.res.assert_problem(422, code);
        assert_eq!(res.res.pointers(), *pointers, "POST {body}");
        let res = patch_view(&fx, &fx.user, &id, None, body.clone()).await;
        res.res.assert_problem(422, code);
        assert_eq!(res.res.pointers(), *pointers, "PATCH {body}");
    }
    let res = patch_view(&fx, &fx.user, &id, None, json!({})).await;
    res.res.assert_problem(422, "VIEW_VALUE_INVALID");
    assert_eq!(res.res.pointers(), [""]);
    // Not JSON or not an object: 400 like every other body.
    let res = post(&fx, &fx.user, json!([1])).await;
    res.res.assert_status(400);

    let items = listed(&fx, &fx.user).await;
    assert_eq!(
        summary(&items),
        [(id, false, 1)],
        "nothing stored or changed"
    );
    assert_eq!(items[0]["pageSize"], 30);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn responses_drop_columns_sort_and_filters_on_fields_the_user_cannot_read() {
    let fx = fixture().await;
    let made = post(&fx, &fx.user, json!({ "page_size": 30 })).await;
    let id: Uuid = made.res.body["id"].as_str().unwrap().parse().unwrap();
    // As if B had been readable when the view was saved (a revoked grant): write it directly.
    let stored_filters = json!({ "logic": "or", "clauses": [
        { "field": "B", "operator": "eq", "value": "secret" },
        // An operator the field no longer takes.
        { "field": "Qty", "operator": "like", "value": "1" },
        { "logic": "and", "clauses": [{ "field": "B__c", "operator": "null", "value": null }] },
        { "logic": "and", "clauses": [
            { "field": "A", "operator": "eq", "value": "a" },
            { "field": "B", "operator": "eq", "value": "b" }
        ] }
    ] });
    sqlx::query(
        "UPDATE view_preferences SET columns = $2::text::jsonb, sort = $3::text::jsonb, \
         filters = $4::text::jsonb WHERE id = $1",
    )
    .bind(id)
    .bind(json!(["Name", "B", "A", "B__c"]).to_string())
    .bind(
        json!([{ "field": "B", "direction": "asc" }, { "field": "Qty", "direction": "desc" }])
            .to_string(),
    )
    .bind(stored_filters.to_string())
    .execute(&sql().await)
    .await
    .unwrap();

    let want_filters = json!({ "logic": "or", "clauses": [
        { "logic": "and", "clauses": [{ "field": "A", "operator": "eq", "value": "a" }] }
    ] });
    let item = listed(&fx, &fx.user).await.remove(0);
    assert_eq!(item["columns"], json!(["Name", "A"]));
    assert_eq!(
        item["sort"],
        json!([{ "field": "Qty", "direction": "desc" }])
    );
    assert_eq!(item["filters"], want_filters);
    assert!(!item.to_string().contains("secret"));
    // The conditions left out are named, once each, and nothing of what they asked.
    assert_eq!(item["droppedFilters"], json!(["B", "Qty"]));

    // A PATCH of another member keeps the stored entries (they come back with the grant) but the
    // response still hides them.
    let res = patch_view(
        &fx,
        &fx.user,
        &id.to_string(),
        None,
        json!({ "density": "compact" }),
    )
    .await;
    res.res.assert_status(200);
    assert_eq!(res.res.body["columns"], json!(["Name", "A"]));
    assert_eq!(res.res.body["filters"], want_filters);
    let kept: String =
        sqlx::query_scalar("SELECT columns::text FROM view_preferences WHERE id = $1")
            .bind(id)
            .fetch_one(&sql().await)
            .await
            .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&kept).unwrap(),
        json!(["Name", "B", "A", "B__c"])
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn a_user_keeps_at_most_100_views_of_one_object() {
    let fx = fixture().await;
    let made = post(&fx, &fx.user, json!({})).await;
    made.res.assert_status(201);
    let first = made.res.body["id"].as_str().unwrap().to_string();
    // Fill the pair to 100 directly (99 more rows of the same user and object).
    sqlx::query(
        "INSERT INTO view_preferences (id, tenant_id, user_id, object_id) \
         SELECT gen_random_uuid(), v.tenant_id, v.user_id, v.object_id \
         FROM view_preferences v, generate_series(1, 99) WHERE v.id = $1",
    )
    .bind(first.parse::<Uuid>().unwrap())
    .execute(&sql().await)
    .await
    .unwrap();
    assert_eq!(listed(&fx, &fx.user).await.len(), 100);

    let full = post(&fx, &fx.user, json!({ "is_default": true })).await;
    full.res.assert_problem(409, "VIEW_LIMIT_REACHED");
    let items = listed(&fx, &fx.user).await;
    assert_eq!(items.len(), 100, "nothing stored");
    assert!(
        items.iter().all(|v| v["isDefault"] == json!(false)),
        "no demotion either"
    );

    // The limit is per user and per object, and freeing one slot allows one more.
    let other = viewer(&fx.host, &fx.admin, &fx.obj).await;
    post(&fx, &other, json!({})).await.res.assert_status(201);
    delete_view(&fx, &fx.user, &first, None)
        .await
        .res
        .assert_status(204);
    post(&fx, &fx.user, json!({})).await.res.assert_status(201);
    post(&fx, &fx.user, json!({}))
        .await
        .res
        .assert_problem(409, "VIEW_LIMIT_REACHED");
}

/// The first-insert race for a default (verifier L84): a fresh pair has no rows to lock, so the
/// writers queue on the lock of the pair and every one of them is saved.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn concurrent_defaults_on_a_fresh_pair_keep_one_default_without_a_server_error() {
    let fx = fixture().await;
    let other = viewer(&fx.host, &fx.admin, &fx.obj).await;
    let path = views(&fx);
    let writes: Vec<_> = (0..16)
        .map(|i| {
            let (host, path, token) = (fx.host.clone(), path.clone(), other.clone());
            tokio::spawn(async move {
                let body = Some(json!({ "is_default": true, "page_size": 20 + i }));
                let sent = send(Method::POST, &host, &path, &token, None, body).await;
                (sent.res.status.as_u16(), sent.res.body["code"].clone())
            })
        })
        .collect();
    let mut statuses = Vec::new();
    for w in writes {
        statuses.push(w.await.unwrap());
    }
    for (status, code) in &statuses {
        assert_eq!((*status, code), (201, &Value::Null), "{statuses:?}");
    }
    let items = listed(&fx, &other).await;
    let defaults = items
        .iter()
        .filter(|v| v["isDefault"] == json!(true))
        .count();
    assert_eq!(defaults, 1, "{items:?}");
    assert_eq!(items.len(), statuses.len(), "{statuses:?}");
}

/// Requests of this database that wait, directly or through another one, for backend `holder`.
async fn waiting_for(db: &sqlx::PgPool, holder: i32, want: i64) {
    for _ in 0..200 {
        let n: i64 = sqlx::query_scalar(
            "WITH RECURSIVE w(pid) AS (\
               SELECT a.pid FROM pg_stat_activity a WHERE $1 = ANY(pg_blocking_pids(a.pid)) \
               UNION \
               SELECT a.pid FROM pg_stat_activity a JOIN w ON w.pid = ANY(pg_blocking_pids(a.pid))) \
             SELECT count(*) FROM w",
        )
        .bind(holder)
        .fetch_one(db)
        .await
        .unwrap();
        if n >= want {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("never saw {want} requests waiting for the held view");
}

/// The deadlock behind an intermittent 500 (CI 2026-12-22): two writers of one pair whose locks
/// cover different views. The first waits for the held view and does not know about a default saved
/// meanwhile; the second locks that default and then waits behind the first, which needs it to demote
/// it. The interleaving is forced here: a held row, not a sleep.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn writers_that_saw_different_views_queue_instead_of_deadlocking() {
    let fx = fixture().await;
    let kept = post(&fx, &fx.user, json!({})).await.res;
    kept.assert_status(201);
    let kept_id: Uuid = kept.body["id"].as_str().unwrap().parse().unwrap();
    // Views are locked in id order: this one goes before `kept`.
    let mut bytes = *kept_id.as_bytes();
    bytes[0] = 0;
    let earlier_id = Uuid::from_bytes(bytes);

    let db = sql().await;
    let mut held = db.begin().await.unwrap();
    let holder: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *held)
        .await
        .unwrap();
    sqlx::query("SELECT 1 FROM view_preferences WHERE id = $1 FOR UPDATE")
        .bind(kept_id)
        .execute(&mut *held)
        .await
        .unwrap();

    let save_default = || {
        let (host, path, token) = (fx.host.clone(), views(&fx), fx.user.clone());
        tokio::spawn(async move {
            let body = Some(json!({ "is_default": true }));
            send(Method::POST, &host, &path, &token, None, body)
                .await
                .res
        })
    };
    let first = save_default();
    waiting_for(&db, holder, 1).await;
    sqlx::query(
        "INSERT INTO view_preferences (id, tenant_id, user_id, object_id, is_default) \
         SELECT $1, tenant_id, user_id, object_id, true FROM view_preferences WHERE id = $2",
    )
    .bind(earlier_id)
    .bind(kept_id)
    .execute(&db)
    .await
    .unwrap();
    let second = save_default();
    waiting_for(&db, holder, 2).await;
    held.rollback().await.unwrap();

    first.await.unwrap().assert_status(201);
    second.await.unwrap().assert_status(201);
    let items = listed(&fx, &fx.user).await;
    assert_eq!(items.len(), 4, "{items:?}");
    let defaults = items.iter().filter(|v| v["isDefault"] == json!(true));
    assert_eq!(defaults.count(), 1, "{items:?}");
}

/// S28 (verifier L84): an unreadable field is answered byte for byte like a missing one.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn an_unreadable_field_is_answered_exactly_like_a_missing_one() {
    let fx = fixture().await;
    let f = |n: &str, k: &str| json!({ "apiName": n, "label": n, "kind": k, "config": {} });
    let bare = object(&fx.host, &fx.admin, &[f("A", "text"), f("Qty", "number")]).await;
    let same = viewer(&fx.host, &fx.admin, &bare).await;
    let bare_path = format!("/api/v1/objects/{}/views", stored(&bare));
    let strip = |v: &Value| {
        let mut v = v.clone();
        if let Some(m) = v.as_object_mut() {
            m.remove("traceId");
            m.remove("instance");
        }
        v.to_string()
    };
    for body in [
        json!({ "columns": ["B"] }),
        json!({ "sort": [{ "field": "B", "direction": "asc" }] }),
        json!({ "filters": [{ "field": "B", "operator": "eq", "value": "x" }] }),
        json!({ "filters": { "logic": "or", "clauses": [
            { "logic": "and", "clauses": [{ "field": "B", "operator": "eq", "value": "x" }] }] } }),
    ] {
        let hidden = post(&fx, &fx.user, body.clone()).await.res;
        let unknown = send(
            Method::POST,
            &fx.host,
            &bare_path,
            &same,
            None,
            Some(body.clone()),
        )
        .await
        .res;
        hidden.assert_problem(422, "VIEW_FIELD_UNKNOWN");
        unknown.assert_problem(422, "VIEW_FIELD_UNKNOWN");
        assert_eq!(strip(&hidden.body), strip(&unknown.body), "{body}");
    }
}

/// A hand-edited row (verifier L84) is narrowed to what the API writes and never leaks.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn a_hand_edited_row_is_narrowed_and_never_leaks() {
    let fx = fixture().await;
    let made = post(&fx, &fx.user, json!({ "page_size": 30 })).await;
    let id: Uuid = made.res.body["id"].as_str().unwrap().parse().unwrap();
    sqlx::query(
        "UPDATE view_preferences SET columns = $2::text::jsonb, sort = $3::text::jsonb, \
         filters = $4::text::jsonb WHERE id = $1",
    )
    .bind(id)
    .bind(json!([1, "Name", null, "B"]).to_string())
    .bind(json!([{ "field": 5 }, {}, "gap"]).to_string())
    .bind(json!({ "logic": 7, "clauses": "nope" }).to_string())
    .execute(&sql().await)
    .await
    .unwrap();
    let item = listed(&fx, &fx.user).await.remove(0);
    assert_eq!(item["columns"], json!(["Name"]));
    assert!(item.get("droppedFilters").is_none(), "{item}");
    assert_eq!(item["sort"], json!([]));
    assert_eq!(item["filters"], json!({ "logic": "and", "clauses": [] }));
    assert!(!item.to_string().contains("\"B\""));
}

/// Rows written by the automatic save of before: nobody chose them, so they carry no mark, and
/// only a write that says a person asked gives it. An old web page still saving by itself can
/// neither mark a row nor write over one a person saved.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn only_a_person_saving_marks_a_view_and_machine_writes_leave_it() {
    let fx = fixture().await;
    let made = post(&fx, &fx.user, json!({})).await;
    made.res.assert_status(201);
    assert_eq!(made.res.body["savedByPerson"], false);
    let id = made.res.body["id"].as_str().unwrap().to_string();
    // As a row of before the mark: the default, with what a visit left in it.
    sqlx::query(
        "UPDATE view_preferences SET is_default = true, columns = '[\"Name\"]', \
         filters = '{\"logic\":\"and\",\"clauses\":[{\"field\":\"A\",\"operator\":\"eq\",\"value\":\"x\"}]}' \
         WHERE id = $1",
    )
    .bind(id.parse::<Uuid>().unwrap())
    .execute(&sql().await)
    .await
    .unwrap();
    let old = listed(&fx, &fx.user).await.remove(0);
    assert_eq!(
        (&old["savedByPerson"], &old["isDefault"]),
        (&json!(false), &json!(true))
    );
    assert_eq!(old["columns"], json!(["Name"]));
    assert_eq!(old["filters"]["clauses"][0]["value"], "x");

    // The old page keeps saving, as before, and marks nothing.
    let machine = json!({ "sort": [{ "field": "A", "direction": "asc" }] });
    let res = patch_view(&fx, &fx.user, &id, None, machine.clone())
        .await
        .res;
    res.assert_status(200);
    assert_eq!(res.body["savedByPerson"], false);

    for bad in [json!(false), json!("true"), json!(null)] {
        patch_view(&fx, &fx.user, &id, None, json!({ "saved_by_person": bad }))
            .await
            .res
            .assert_problem(422, "VIEW_VALUE_INVALID");
    }

    // A person saves it: the same row is theirs, and still the only default.
    let mine =
        json!({ "columns": ["Name", "A"], "filters": [], "sort": [], "saved_by_person": true });
    let res = patch_view(&fx, &fx.user, &id, None, mine).await.res;
    res.assert_status(200);
    assert_eq!(res.body["savedByPerson"], true);
    let items = listed(&fx, &fx.user).await;
    assert_eq!(items.len(), 1);
    let saved = items[0].clone();

    for body in [
        machine,
        json!({ "columns": ["Name"] }),
        json!({ "filters": [{ "field": "A", "operator": "eq", "value": "y" }] }),
        json!({ "page_size": 50 }),
    ] {
        patch_view(&fx, &fx.user, &id, None, body.clone())
            .await
            .res
            .assert_problem(409, "VIEW_SAVED_BY_PERSON");
        assert_eq!(listed(&fx, &fx.user).await[0], saved, "{body}");
    }
    let change = json!({ "page_size": 50, "saved_by_person": true });
    let res = patch_view(&fx, &fx.user, &id, None, change).await.res;
    res.assert_status(200);
    assert_eq!(
        (&res.body["pageSize"], &res.body["savedByPerson"]),
        (&json!(50), &json!(true))
    );

    let res = post(&fx, &fx.user, json!({ "saved_by_person": true }))
        .await
        .res;
    res.assert_status(201);
    assert_eq!(res.body["savedByPerson"], true);
}

/// Rows nobody can have written through the API never break an answer, and what cannot be asked
/// of the list is not in it.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL, TENANCY_ADMIN_DATABASE_URL and CONTRACT_* (run-rust.sh)"]
async fn conditions_without_an_operator_or_a_value_are_left_out() {
    let fx = fixture().await;
    let made = post(&fx, &fx.user, json!({})).await;
    let id: Uuid = made.res.body["id"].as_str().unwrap().parse().unwrap();
    sqlx::query("UPDATE view_preferences SET filters = $2::text::jsonb WHERE id = $1")
        .bind(id)
        .bind(
            json!({ "logic": "and", "clauses": [
                1, null,
                { "field": "A" },
                { "field": "A", "operator": "zz", "value": "x" },
                { "field": "A", "operator": "eq" },
                { "field": "A", "operator": "eq", "value": null },
                { "field": "A", "operator": "null" },
                { "field": "A", "operator": "eq", "value": "a" }
            ] })
            .to_string(),
        )
        .execute(&sql().await)
        .await
        .unwrap();
    let item = listed(&fx, &fx.user).await.remove(0);
    assert_eq!(
        item["filters"]["clauses"],
        json!([
            { "field": "A", "operator": "null" },
            { "field": "A", "operator": "eq", "value": "a" }
        ])
    );
}
