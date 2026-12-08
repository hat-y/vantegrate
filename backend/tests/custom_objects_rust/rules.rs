//! Validation rules and lifecycle details answered before the database: every TS rule that
//! applies, the checks the TS service left to DB CHECKs (so they were 500s), malformed input.

use super::*;

fn objects() -> String {
    format!("{ADMIN_PATH}/objects")
}

async fn post_object(host: &str, t: &str, body: Value) -> Res {
    call(Method::POST, host, &objects(), Some(t), Some(body)).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn object_input_is_validated_with_pointers_and_creates_nothing() {
    let host = host("acme");
    let t = admin(&host).await;
    let ok = |name: &str| json!({ "apiName": name, "label": "L", "pluralLabel": "Ls" });
    let with = |k: &str, v: Value| {
        let mut b = ok(&base("Val"));
        b[k] = v;
        b
    };
    let cases = [
        (with("apiName", json!(5)), "/apiName"),
        (with("apiName", json!("a".repeat(78))), "/apiName"),
        (with("apiName", json!("caf\u{e9}")), "/apiName"),
        (with("apiName", json!("a\0b")), "/apiName"),
        (with("label", json!("   ")), "/label"),
        (with("label", json!("x\0")), "/label"),
        (with("label", json!("x".repeat(201))), "/label"),
        (with("pluralLabel", json!("")), "/pluralLabel"),
        (with("description", json!(5)), "/description"),
        (with("description", json!("d\0")), "/description"),
        (with("owd", json!("everyone")), "/owd"),
        (with("owd", json!(null)), "/owd"),
        (with("surprise", json!(true)), "/surprise"),
    ];
    for (body, pointer) in cases {
        let res = post_object(&host, &t, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.pointers().contains(&pointer.to_string()),
            "{body}: {}",
            res.body
        );
    }
    for body in [json!([]), json!(null), json!("text"), json!(5)] {
        post_object(&host, &t, body)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    // Reserved first segments of a capability key and a clash with a system object's resource.
    for reserved in ["Setup", "TAB", "app", "Tool"] {
        let res = post_object(&host, &t, ok(reserved)).await;
        res.assert_problem(400, "INVALID_API_NAME");
    }
    post_object(&host, &t, ok("Customers"))
        .await
        .assert_problem(409, "OBJECT_ALREADY_EXISTS");
    let stem = base("B");
    let longest = format!("{stem}{}", "b".repeat(77 - stem.len()));
    let boundary = post_object(&host, &t, ok(&longest)).await;
    assert_eq!(
        boundary.assert_status(201).body["apiName"]
            .as_str()
            .unwrap()
            .len(),
        80
    );
    let list = call(
        Method::GET,
        &host,
        &format!("{}?pageSize=100", objects()),
        Some(&t),
        None,
    )
    .await;
    assert!(
        !api_names(&list.body)
            .iter()
            .any(|n| n.starts_with("Val") || n == "Customers__c")
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn the_owd_and_capability_key_of_an_object_are_stored_and_editable() {
    let host = host("acme");
    let t = admin(&host).await;
    let name = base("Owd");
    let body = json!({ "apiName": name, "label": "L", "pluralLabel": "Ls", "owd": "public_read" });
    let created = post_object(&host, &t, body).await;
    let o = &created.assert_status(201).body;
    assert_eq!(o["owd"], "public_read", "{o}");
    assert_eq!(o["permissionResource"], name.to_ascii_lowercase(), "{o}");
    let plain = object(&host, &t, &base("Dflt")).await;
    assert_eq!(plain["owd"], "private", "the default OWD is Private (S24)");
    let path = format!("{}/{}", objects(), o["id"].as_str().unwrap());
    let res = call(
        Method::PATCH,
        &host,
        &path,
        Some(&t),
        Some(json!({ "owd": "public_read_write" })),
    )
    .await;
    assert_eq!(res.assert_status(200).body["owd"], "public_read_write");
    assert_eq!(
        res.body["version"], 2,
        "an edit bumps the version: {}",
        res.body
    );
    call(
        Method::PATCH,
        &host,
        &path,
        Some(&t),
        Some(json!({ "owd": "open" })),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
    let by_name = format!("{}/by-api-name/{}__c", objects(), name);
    let read = call(Method::GET, &host, &by_name, Some(&t), None).await;
    assert_eq!(read.body["owd"], "public_read_write");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn field_input_is_validated_before_the_database() {
    let host = host("acme");
    let t = admin(&host).await;
    let obj = object(&host, &t, &base("Fld")).await;
    let id = obj["id"].as_str().unwrap();
    let ok = |name: &str| json!({ "apiName": name, "label": "L", "kind": "text" });
    let with = |k: &str, v: Value| {
        let mut b = ok("Good");
        b[k] = v;
        b
    };
    let cases = [
        (with("apiName", json!("a b")), "/apiName"),
        (with("apiName", json!("9a")), "/apiName"),
        (with("apiName", json!("a".repeat(38))), "/apiName"),
        (with("apiName", json!("x\0")), "/apiName"),
        (with("label", json!("")), "/label"),
        (with("kind", json!("Text")), "/kind"),
        (with("kind", json!(null)), "/kind"),
        (with("required", json!("yes")), "/required"),
        (with("isUnique", json!(true)), "/isUnique"),
        (with("isIndexed", json!(1)), "/isIndexed"),
        (with("displayOrder", json!(1.5)), "/displayOrder"),
        (with("displayOrder", json!("1")), "/displayOrder"),
        (with("config", json!("text")), "/config"),
        (with("config", json!([1])), "/config"),
        (with("config", json!({ "regex": "(" })), "/config"),
        (
            with("config", json!({ "minLength": 5, "maxLength": 2 })),
            "/config",
        ),
        (with("defaultValue", json!(5)), "/defaultValue"),
        (with("surprise", json!(1)), "/surprise"),
    ];
    for (body, pointer) in cases {
        let res = field(&host, &t, id, body.clone()).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.pointers().contains(&pointer.to_string()),
            "{body}: {}",
            res.body
        );
    }
    for body in [json!([]), json!(null), json!("x")] {
        field(&host, &t, id, body)
            .await
            .assert_problem(400, "VALIDATION_ERROR");
    }
    let fields = call(
        Method::GET,
        &host,
        &format!("{}/{id}/fields", objects()),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(fields.body["total"], 1, "only Name exists: {}", fields.body);
    // `is_unique` needs `is_indexed` unless the field is a lookup (the DB CHECK, answered as 400).
    let ok_unique = field(&host, &t, id, json!({ "apiName": "U", "label": "U", "kind": "text", "isUnique": true, "isIndexed": true })).await;
    ok_unique.assert_status(201);
    let lookup = json!({ "apiName": "Ref", "label": "R", "kind": "lookup", "isUnique": true, "config": { "objectApiName": "Customer" } });
    field(&host, &t, id, lookup).await.assert_status(201);
    let default = json!({ "apiName": "Dv", "label": "D", "kind": "picklist", "config": { "options": ["a", "b"] }, "defaultValue": "b" });
    assert_eq!(
        field(&host, &t, id, default).await.assert_status(201).body["defaultValue"],
        "b"
    );
    let wrong = json!({ "apiName": "Dw", "label": "D", "kind": "picklist", "config": { "options": ["a"] }, "defaultValue": "z" });
    field(&host, &t, id, wrong)
        .await
        .assert_problem(400, "VALIDATION_ERROR");
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_field_config_is_validated_on_patch_and_only_label_order_and_config_change() {
    let host = host("acme");
    let t = admin(&host).await;
    let obj = object(&host, &t, &base("Pat")).await;
    let id = obj["id"].as_str().unwrap();
    let f = field(
        &host,
        &t,
        id,
        json!({ "apiName": "N", "label": "N", "kind": "number" }),
    )
    .await;
    let fid = f.assert_status(201).body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let path = format!("{}/{id}/fields/{fid}", objects());
    let patch = |b: Value| call(Method::PATCH, &host, &path, Some(&t), Some(b));
    patch(json!({ "config": { "min": "x" } }))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    patch(json!({ "config": 5 }))
        .await
        .assert_problem(400, "VALIDATION_ERROR");
    for body in [
        json!({}),
        json!({ "kind": "text" }),
        json!({ "apiName": "Z" }),
        json!({ "required": true }),
        json!({ "label": "" }),
    ] {
        patch(body).await.assert_problem(400, "VALIDATION_ERROR");
    }
    let ok = patch(json!({ "config": { "min": 1, "max": 5 } })).await;
    assert_eq!(
        ok.assert_status(200).body["config"],
        json!({ "min": 1, "max": 5 })
    );
    assert_eq!(
        (ok.body["kind"].as_str(), ok.body["version"].as_i64()),
        (Some("number"), Some(2))
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn an_inactive_object_takes_no_new_fields_but_its_schema_is_readable_on_request() {
    let host = host("acme");
    let (t, agent) = (admin(&host).await, agent(&host).await);
    let obj = object(&host, &t, &base("Off")).await;
    let (id, stored) = (
        obj["id"].as_str().unwrap(),
        obj["apiName"].as_str().unwrap(),
    );
    let f = field(
        &host,
        &t,
        id,
        json!({ "apiName": "Keep", "label": "K", "kind": "text" }),
    )
    .await;
    let fid = f.assert_status(201).body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let dead = field(
        &host,
        &t,
        id,
        json!({ "apiName": "Gone", "label": "G", "kind": "text" }),
    )
    .await;
    let gone = dead.assert_status(201).body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let path = format!("{}/{id}", objects());
    call(
        Method::POST,
        &host,
        &format!("{path}/fields/{gone}/disable"),
        Some(&t),
        None,
    )
    .await
    .assert_status(204);

    let schema = format!("/api/v1/objects/{stored}/schema");
    // FLS is fail-closed (S28) and a new field is granted to the `setup:manage` sets only (S29):
    // the administrator reads the fields below; the agent has no grant on the object at all, so
    // its schema is 403 (T26).
    call(Method::GET, &host, &schema, Some(&agent), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    let shown = call(Method::GET, &host, &schema, Some(&t), None).await;
    let mut visible = api_names(&shown.assert_status(200).body["fields"]);
    visible.sort();
    assert_eq!(
        visible,
        ["Keep__c", "Name__c"],
        "inactive fields are hidden by default"
    );
    let all = call(
        Method::GET,
        &host,
        &format!("{schema}?includeInactive=true"),
        Some(&t),
        None,
    )
    .await;
    assert!(api_names(&all.assert_status(200).body["fields"]).contains(&"Gone__c".to_string()));
    let one = call(
        Method::GET,
        &host,
        &format!("{schema}?includeInactive=1"),
        Some(&t),
        None,
    )
    .await;
    assert!(api_names(&one.body["fields"]).contains(&"Gone__c".to_string()));

    call(
        Method::POST,
        &host,
        &format!("{path}/disable"),
        Some(&t),
        None,
    )
    .await
    .assert_status(204);
    // The agent has no access: an inactive object is the same 403 as an active one (T28); the
    // administrator gets the inactive code.
    call(Method::GET, &host, &schema, Some(&agent), None)
        .await
        .assert_problem(403, "FORBIDDEN");
    call(Method::GET, &host, &schema, Some(&t), None)
        .await
        .assert_problem(404, "OBJECT_INACTIVE");
    let inactive = call(
        Method::GET,
        &host,
        &format!("{schema}?includeInactive=true"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(
        inactive.assert_status(200).body["object"]["isActive"],
        false
    );
    assert!(api_names(&inactive.body["fields"]).contains(&"Keep__c".to_string()));
    // Admin field listing also works on a disabled object; creating a field does not (404).
    let listed = call(
        Method::GET,
        &host,
        &format!("{path}/fields"),
        Some(&t),
        None,
    )
    .await;
    assert!(api_names(&listed.assert_status(200).body).contains(&"Keep__c".to_string()));
    let again = field(
        &host,
        &t,
        id,
        json!({ "apiName": "Late", "label": "L", "kind": "text" }),
    )
    .await;
    again.assert_problem(404, "OBJECT_NOT_FOUND");
    // A field of a disabled object can still be disabled/restored/patched (TS only needs the parent to exist).
    call(
        Method::PATCH,
        &host,
        &format!("{path}/fields/{fid}"),
        Some(&t),
        Some(json!({ "label": "K2" })),
    )
    .await
    .assert_status(200);
}
