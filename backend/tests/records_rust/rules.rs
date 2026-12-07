//! Value rules of the record routes (ADR-0001 D29): per field kind (core-metadata), defaults and
//! required, unique and lookup checks (also under concurrency), malformed input.

use super::*;

fn fields() -> Vec<Value> {
    vec![
        json!({ "apiName": "Tx", "label": "Tx", "kind": "text",
                "config": { "minLength": 2, "maxLength": 5, "regex": "^[a-z]+$" } }),
        json!({ "apiName": "Qty", "label": "Qty", "kind": "number",
                "config": { "integer": true, "min": 0, "max": 10 } }),
        json!({ "apiName": "Day", "label": "Day", "kind": "date", "config": { "format": "date" } }),
        json!({ "apiName": "Flag", "label": "Flag", "kind": "boolean" }),
        json!({ "apiName": "Pick", "label": "Pick", "kind": "picklist",
                "config": { "options": ["red", "green"] } }),
        json!({ "apiName": "Pic", "label": "Pic", "kind": "image" }),
        json!({ "apiName": "Url", "label": "Url", "kind": "link" }),
        json!({ "apiName": "Level", "label": "Level", "kind": "text", "required": true,
                "defaultValue": "L1" }),
        json!({ "apiName": "Code", "label": "Code", "kind": "text", "isUnique": true,
                "isIndexed": true }),
    ]
}

/// A custom object with every kind and an ACTOR user holding the four record actions on it and
/// `setup:manage` (so the tests can also use the admin routes); the fixture admin is not changed.
/// Returns (host, actor token, object).
pub(crate) async fn setup() -> (String, String, Value) {
    let host = host("acme");
    let admin = admin(&host).await;
    let mut all = fields();
    let obj = object(&host, &admin, &[]).await;
    all.push(
        json!({ "apiName": "Peer", "label": "Peer", "kind": "lookup",
                     "config": { "objectApiName": stored(&obj) } }),
    );
    for f in all {
        let path = format!(
            "{ADMIN_PATH}/objects/{}/fields",
            obj["id"].as_str().unwrap()
        );
        call(Method::POST, &host, &path, Some(&admin), Some(f))
            .await
            .assert_status(201);
    }
    let actor = new_user(&host, &admin).await;
    let res = resource(&obj);
    let grants: Vec<String> = ["read", "create", "edit", "delete"]
        .iter()
        .map(|a| format!("{res}:{a}"))
        .chain(["setup:manage".to_string()])
        .collect();
    grant(&host, &admin, &actor, &grants).await;
    // Fail-closed FLS (T10d1): the rule tests need every field readable and editable.
    grant_on(&host, &admin, &actor, &res, &[]).await;
    (host, actor, obj)
}

async fn live_count(obj: &Value) -> i64 {
    let id: Uuid = obj["id"].as_str().unwrap().parse().unwrap();
    sqlx::query_scalar("SELECT count(*) FROM custom_object_records WHERE object_id = $1")
        .bind(id)
        .fetch_one(&sql().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_field_kind_enforces_its_rules_on_create_and_patch() {
    let (host, t, obj) = setup().await;
    let base_rec = id_of(&create(&host, &t, &obj, json!({ "Name": "Base" })).await);
    let cases: [(&str, Vec<Value>, Vec<Value>); 8] = [
        (
            "Tx",
            vec![json!("a"), json!("toolong"), json!("AB"), json!(5)],
            vec![json!("abc")],
        ),
        (
            "Qty",
            vec![json!(-1), json!(11), json!(1.5), json!("3")],
            vec![json!(0), json!(10)],
        ),
        (
            "Day",
            vec![json!("2025-13-01"), json!("yesterday"), json!(20250101)],
            vec![json!("2025-01-31")],
        ),
        ("Flag", vec![json!("true"), json!(1)], vec![json!(false)]),
        ("Pick", vec![json!("blue"), json!(1)], vec![json!("green")]),
        (
            "Pic",
            vec![json!("ftp://x/y.png"), json!("not a url"), json!(3)],
            vec![json!("https://x.test/a.png")],
        ),
        (
            "Url",
            vec![json!("javascript:alert(1)"), json!([])],
            vec![json!("http://x.test")],
        ),
        ("Peer", vec![json!("not-a-uuid"), json!(7)], vec![]),
    ];
    for (field, bad, good) in cases {
        for value in bad {
            let data = json!({ "Name": "Bad", field: value });
            let res = create(&host, &t, &obj, data).await;
            res.assert_problem(400, "VALIDATION_ERROR");
            assert_eq!(
                res.pointers(),
                [format!("/data/{field}")],
                "{field} {value}"
            );
            let res = patch(&host, &t, &obj, &base_rec, json!({ field: value })).await;
            res.assert_problem(400, "VALIDATION_ERROR");
            assert_eq!(res.pointers(), [format!("/data/{field}")]);
        }
        for value in good {
            let made = create(&host, &t, &obj, json!({ "Name": "Good", field: value })).await;
            made.assert_status(201);
            assert_eq!(made.body["data"][field], value);
            patch(&host, &t, &obj, &base_rec, json!({ field: value }))
                .await
                .assert_status(200);
        }
    }
    // Several broken members are all reported.
    let res = create(
        &host,
        &t,
        &obj,
        json!({ "Name": "x", "Qty": 99, "Flag": "no" }),
    )
    .await;
    res.assert_problem(400, "VALIDATION_ERROR");
    let mut pointers = res.pointers();
    pointers.sort();
    assert_eq!(pointers, ["/data/Flag", "/data/Qty"]);
    // Only the good records were stored (base + one per good value).
    assert_eq!(live_count(&obj).await, 1 + 8);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn defaults_required_fields_and_null_clearing() {
    let (host, t, obj) = setup().await;
    // The default fills an absent member; Name is required; null is "absent".
    let made = create(&host, &t, &obj, json!({ "Name": "A", "Tx": null })).await;
    made.assert_status(201);
    assert_eq!(made.body["data"], json!({ "Name": "A", "Level": "L1" }));
    let id = made.body["id"].as_str().unwrap().to_string();
    let no_name = create(&host, &t, &obj, json!({ "Tx": "abc" })).await;
    no_name.assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(no_name.pointers(), ["/data/Name"]);
    let explicit = create(&host, &t, &obj, json!({ "Name": "B", "Level": "custom" })).await;
    assert_eq!(explicit.body["data"]["Level"], "custom");

    // Patch: null clears an optional field, is refused on a required one, `__c` keys are accepted.
    patch(&host, &t, &obj, &id, json!({ "Tx": "abc" }))
        .await
        .assert_status(200);
    let cleared = patch(&host, &t, &obj, &id, json!({ "Tx": null })).await;
    assert_eq!(cleared.body["data"], json!({ "Name": "A", "Level": "L1" }));
    for field in ["Name", "Level"] {
        let res = patch(&host, &t, &obj, &id, json!({ field: null })).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert_eq!(res.pointers(), [format!("/data/{field}")]);
    }
    let suffixed = patch(
        &host,
        &t,
        &obj,
        &id,
        json!({ "Tx__c": "xyz", "Name__c": "Renamed" }),
    )
    .await;
    assert_eq!(
        suffixed.body["data"],
        json!({ "Name": "Renamed", "Level": "L1", "Tx": "xyz" })
    );
    // The same field twice (`Tx` and `Tx__c`) is ambiguous.
    let twice = patch(&host, &t, &obj, &id, json!({ "Tx": "abc", "Tx__c": "abd" })).await;
    twice.assert_problem(400, "VALIDATION_ERROR");
    // Only the creating write changed `lastModifiedBy`/`updatedAt`; a no-op patch changes nothing.
    let before = get(&host, &t, &obj, &id).await.body;
    let same = patch(&host, &t, &obj, &id, json!({ "Name": "Renamed" })).await;
    assert_eq!(same.body, before);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn unique_fields_refuse_live_duplicates_but_not_their_own_value() {
    let (host, t, obj) = setup().await;
    let first = create(&host, &t, &obj, json!({ "Name": "A", "Code": "K1" })).await;
    let first_id = id_of(&first);
    let dup = create(&host, &t, &obj, json!({ "Name": "B", "Code": "K1" })).await;
    dup.assert_problem(409, "DUPLICATE_VALUE");
    assert_eq!(dup.pointers(), ["/data/Code"]);
    let second = id_of(&create(&host, &t, &obj, json!({ "Name": "B", "Code": "K2" })).await);
    patch(&host, &t, &obj, &second, json!({ "Code": "K1" }))
        .await
        .assert_problem(409, "DUPLICATE_VALUE");
    // Its own value is not a duplicate; case differs = different value.
    patch(
        &host,
        &t,
        &obj,
        &first_id,
        json!({ "Code": "K1", "Name": "A2" }),
    )
    .await
    .assert_status(200);
    id_of(&create(&host, &t, &obj, json!({ "Name": "C", "Code": "k1" })).await);
    // Records without the field never collide with each other.
    id_of(&create(&host, &t, &obj, json!({ "Name": "D" })).await);
    id_of(&create(&host, &t, &obj, json!({ "Name": "E" })).await);
    // A deleted record frees its value; restoring it while the value is taken is refused.
    action(&host, &t, &obj, &first_id, "delete")
        .await
        .assert_status(204);
    let reuse = id_of(&create(&host, &t, &obj, json!({ "Name": "F", "Code": "K1" })).await);
    action(&host, &t, &obj, &first_id, "restore")
        .await
        .assert_problem(409, "DUPLICATE_VALUE");
    assert_eq!(
        get(&host, &t, &obj, &first_id).await.status,
        404,
        "still deleted"
    );
    action(&host, &t, &obj, &reuse, "delete")
        .await
        .assert_status(204);
    action(&host, &t, &obj, &first_id, "restore")
        .await
        .assert_status(204);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn concurrent_unique_writes_never_duplicate_or_fail_with_a_server_error() {
    let (host, t, obj) = setup().await;
    let creates = (0..16).map(|i| {
        let (host, t, obj) = (host.clone(), t.clone(), obj.clone());
        tokio::spawn(async move {
            create(
                &host,
                &t,
                &obj,
                json!({ "Name": format!("C{i}"), "Code": "RACE" }),
            )
            .await
            .status
        })
    });
    let statuses: Vec<u16> = futures_join(creates).await;
    assert_eq!(
        statuses.iter().filter(|s| **s == 201).count(),
        1,
        "{statuses:?}"
    );
    assert!(
        statuses.iter().all(|s| matches!(s, 201 | 409)),
        "{statuses:?}"
    );

    // Patches racing each other (and a create) for the same value: one winner.
    let mut ids = vec![];
    for i in 0..8 {
        ids.push(id_of(
            &create(&host, &t, &obj, json!({ "Name": format!("P{i}") })).await,
        ));
    }
    let writes = ids.iter().cloned().map(|id| {
        let (host, t, obj) = (host.clone(), t.clone(), obj.clone());
        tokio::spawn(async move {
            patch(&host, &t, &obj, &id, json!({ "Code": "RACE2" }))
                .await
                .status
        })
    });
    let statuses: Vec<u16> = futures_join(writes).await;
    assert_eq!(
        statuses.iter().filter(|s| **s == 200).count(),
        1,
        "{statuses:?}"
    );
    assert!(
        statuses.iter().all(|s| matches!(s, 200 | 409)),
        "{statuses:?}"
    );
    let obj_id: Uuid = obj["id"].as_str().unwrap().parse().unwrap();
    let dupes: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM (SELECT data->>'Code' FROM custom_object_records \
         WHERE object_id = $1 AND deleted_at IS NULL AND data ? 'Code' \
         GROUP BY 1 HAVING count(*) > 1) d",
    )
    .bind(obj_id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(dupes, 0);
}

pub(crate) async fn futures_join(
    handles: impl Iterator<Item = tokio::task::JoinHandle<StatusCode>>,
) -> Vec<u16> {
    let mut out = vec![];
    for h in handles.collect::<Vec<_>>() {
        out.push(h.await.expect("task").as_u16());
    }
    out
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn lookups_need_a_live_record_of_the_same_tenant_even_while_it_is_deleted() {
    let (host, t, obj) = setup().await;
    let target = id_of(&create(&host, &t, &obj, json!({ "Name": "T" })).await);
    let ok = create(&host, &t, &obj, json!({ "Name": "R", "Peer": target })).await;
    ok.assert_status(201);
    let missing = Uuid::now_v7().to_string();
    let res = create(&host, &t, &obj, json!({ "Name": "R", "Peer": missing })).await;
    res.assert_problem(422, "LOOKUP_TARGET_MISSING");
    assert_eq!(res.pointers(), ["/data/Peer"]);
    // A record of another tenant (same id space) is not a target.
    let globex = (self::host("globex"), ());
    let g_admin = admin(&globex.0).await;
    let g_obj = object(&globex.0, &g_admin, &[]).await;
    let g = new_user(&globex.0, &g_admin).await;
    grant_on(&globex.0, &g_admin, &g, &resource(&g_obj), &["create"]).await;
    let foreign = id_of(&create(&globex.0, &g, &g_obj, json!({ "Name": "G" })).await);
    create(&host, &t, &obj, json!({ "Name": "R", "Peer": foreign }))
        .await
        .assert_problem(422, "LOOKUP_TARGET_MISSING");
    // Patching to a missing target is refused and leaves the record alone.
    let rec = id_of(&create(&host, &t, &obj, json!({ "Name": "R2" })).await);
    patch(&host, &t, &obj, &rec, json!({ "Peer": missing }))
        .await
        .assert_problem(422, "LOOKUP_TARGET_MISSING");
    assert!(get(&host, &t, &obj, &rec).await.body["data"]["Peer"].is_null());

    // Creating references while the target is deleted concurrently: no server error, and every
    // answer is one of the two legal outcomes.
    let race = (0..8).map(|i| {
        let (host, t, obj, target) = (host.clone(), t.clone(), obj.clone(), target.clone());
        tokio::spawn(async move {
            if i == 4 {
                action(&host, &t, &obj, &target, "delete").await.status
            } else {
                create(
                    &host,
                    &t,
                    &obj,
                    json!({ "Name": format!("L{i}"), "Peer": target }),
                )
                .await
                .status
            }
        })
    });
    let statuses: Vec<u16> = futures_join(race).await;
    assert!(
        statuses.iter().all(|s| matches!(s, 201 | 204 | 422)),
        "{statuses:?}"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn malformed_bodies_ids_and_names_are_client_errors_never_500() {
    let (host, t, obj) = setup().await;
    let before = live_count(&obj).await;
    let path = records(&obj);
    let post = |body: Value| call(Method::POST, &host, &path, Some(&t), Some(body));
    for body in [
        json!({}),
        json!({ "data": [] }),
        json!({ "data": "x" }),
        json!({ "data": null }),
        json!({ "data": { "Name": "A" }, "extra": 1 }),
        json!([]),
        json!("s"),
        json!(null),
        json!({ "data": { "Name": "a\u{0}b" } }),
        json!({ "data": { "Name\u{0}": "a" } }),
        json!({ "data": { "Name": "A", "Tx": "a\u{0}" } }),
        json!({ "data": { "": 1 } }),
        json!({ "data": { "Name": "A", "x".repeat(5000): 1 } }),
        json!({ "data": { "Name": "A", "Flag": { "deep": [[[[]]]] } } }),
    ] {
        let res = post(body.clone()).await;
        assert!(
            res.status.is_client_error(),
            "{body}: {} {}",
            res.status,
            res.body
        );
        assert!(
            res.content_type.starts_with("application/problem+json"),
            "{body}"
        );
    }
    // Not JSON / no body / wrong content: 400, never 500.
    let client = reqwest::Client::new();
    let url = format!("{}{path}", env("TENANCY_BASE_URL").trim_end_matches('/'));
    for raw in ["", "{", "{\"data\":{\"Qty\":1e999}}", "\u{0}"] {
        let res = client
            .post(&url)
            .header("host", &host)
            .bearer_auth(&t)
            .header("content-type", "application/json")
            .body(raw.to_string())
            .send()
            .await
            .unwrap();
        assert!(res.status().is_client_error(), "{raw:?}: {}", res.status());
    }
    assert_eq!(live_count(&obj).await, before, "nothing was stored");

    // Ids and api names that cannot exist: 404 with the stable codes.
    let rec = id_of(&create(&host, &t, &obj, json!({ "Name": "A" })).await);
    for bad in [
        "x",
        "%00",
        "0".repeat(40).as_str(),
        "%C3%B1",
        &rec.to_uppercase()[..35],
        "a%2Fb",
    ] {
        for suffix in ["", "/delete", "/restore"] {
            let p = format!("{path}/{bad}{suffix}");
            let method = if suffix.is_empty() {
                Method::GET
            } else {
                Method::POST
            };
            let res = call(method, &host, &p, Some(&t), None).await;
            res.assert_problem(404, "RECORD_NOT_FOUND");
        }
    }
    for name in ["%00", "%C3%B1", &"A".repeat(5000), "a-b", "9x"] {
        let p = format!("/api/v1/objects/{name}/records");
        let res = call(
            Method::POST,
            &host,
            &p,
            Some(&t),
            Some(json!({ "data": { "Name": "x" } })),
        )
        .await;
        res.assert_problem(404, "OBJECT_NOT_FOUND");
    }
    // An object that does not exist is 404 on every route (GET included).
    let ghost = format!("/api/v1/objects/Nope__c/records/{}", Uuid::now_v7());
    call(Method::GET, &host, &ghost, Some(&t), None)
        .await
        .assert_problem(404, "OBJECT_NOT_FOUND");
    // An upper-case UUID is the same record.
    get(&host, &t, &obj, &rec.to_uppercase())
        .await
        .assert_status(200);
}

/// L64 verify defect: equal numbers spelled differently (`1` vs `1.0`) took different unique locks
/// while the probe treats them as equal, so concurrent writers could store both. The lock now
/// uses the numeric value.
#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn equal_numbers_in_different_spellings_never_race_into_duplicates() {
    let (host, t, obj) = setup().await;
    let path = format!(
        "{ADMIN_PATH}/objects/{}/fields",
        obj["id"].as_str().unwrap()
    );
    call(
        Method::POST,
        &host,
        &path,
        Some(&t),
        Some(json!({ "apiName": "Num", "label": "Num", "kind": "number",
                      "isUnique": true, "isIndexed": true })),
    )
    .await
    .assert_status(201);
    // The new field needs its own FLS grant (T10d1).
    let admin = admin(&host).await;
    grant_on(&host, &admin, &t, &resource(&obj), &[]).await;
    for round in 0..3u64 {
        let base = 1000 + round * 10;
        // u64 serializes as `1000`, f64 as `1000.0`: the same jsonb number.
        let spellings = [
            json!(base),
            json!(base as f64),
            json!(base),
            json!(base as f64),
        ];
        let writes = (0..12).map(|i| {
            let (host, t, obj) = (host.clone(), t.clone(), obj.clone());
            let value = spellings[i % spellings.len()].clone();
            tokio::spawn(async move {
                create(
                    &host,
                    &t,
                    &obj,
                    json!({ "Name": format!("N{round}-{i}"), "Num": value }),
                )
                .await
                .status
            })
        });
        let statuses: Vec<u16> = futures_join(writes).await;
        assert_eq!(
            statuses.iter().filter(|s| **s == 201).count(),
            1,
            "round {round}: {statuses:?}"
        );
        assert!(
            statuses.iter().all(|s| matches!(s, 201 | 409)),
            "{statuses:?}"
        );
    }
    let obj_id: Uuid = obj["id"].as_str().unwrap().parse().unwrap();
    let dupes: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM (SELECT (data->'Num')::numeric FROM custom_object_records \
         WHERE object_id = $1 AND deleted_at IS NULL AND data ? 'Num' \
         GROUP BY 1 HAVING count(*) > 1) d",
    )
    .bind(obj_id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert_eq!(dupes, 0);
}
