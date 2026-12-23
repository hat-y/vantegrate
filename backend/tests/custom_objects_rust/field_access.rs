//! Field access given at creation (T10d1, S28, S29): every permission set holding `setup:manage`
//! gets read + edit on a new field (and on the `Name` of a new object), `fieldAccess` names more.

use super::*;

const READ: i32 = 1;
const EDIT: i32 = 4;

/// `{set key -> mask}` of the field grants on `<resource>.<field>` in `acme`.
async fn masks(resource: &str, field: &str) -> Vec<(String, i32)> {
    sqlx::query_as(
        "SELECT s.key, g.actions_mask FROM permission_set_grants g \
         JOIN permission_sets s ON s.id = g.permission_set_id \
         JOIN tenants t ON t.id = g.tenant_id \
         WHERE t.slug = 'acme' AND g.resource_type = 'field' AND g.resource_key = $1 \
         ORDER BY s.key",
    )
    .bind(format!("{resource}.{field}"))
    .fetch_all(&sql().await)
    .await
    .unwrap()
}

async fn new_set(host: &str, t: &str, grants: &[&str]) -> String {
    let key = base("fa-set-").to_lowercase();
    let body = json!({ "key": key, "label": "FA", "grants": grants });
    let res = call(
        Method::POST,
        host,
        "/api/v1/permission-sets",
        Some(t),
        Some(body),
    )
    .await;
    res.assert_status(201);
    key
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_new_field_and_name_go_to_the_setup_manage_sets_only() {
    let host = host("acme");
    let t = admin(&host).await;
    let plain = new_set(&host, &t, &["setup:manage"]).await;
    let other = new_set(&host, &t, &[]).await;
    let obj = object(&host, &t, &base("Fa")).await;
    let (id, resource) = (
        obj["id"].as_str().unwrap(),
        obj["permissionResource"].as_str().unwrap(),
    );
    field(
        &host,
        &t,
        id,
        json!({ "apiName": "Qty", "label": "Q", "kind": "number" }),
    )
    .await
    .assert_status(201);
    for f in ["Name", "Qty"] {
        let got = masks(resource, f).await;
        assert!(got.contains(&(plain.clone(), READ | EDIT)), "{f}: {got:?}");
        assert!(
            got.contains(&("system_administrator".into(), READ | EDIT)),
            "{f}: {got:?}"
        );
        assert!(got.iter().all(|(k, _)| *k != other), "{f}: {got:?}");
    }
    // Other suites on this database expect every `setup:manage` set to hold the seeded grants.
    let path = format!("/api/v1/permission-sets/{plain}");
    let gone = call(Method::DELETE, &host, &path, Some(&t), None).await;
    assert!(gone.status.is_success(), "{}: {}", gone.status, gone.body);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn field_access_grants_the_named_sets_and_edit_implies_read() {
    let host = host("acme");
    let t = admin(&host).await;
    let (a, b, c) = (
        new_set(&host, &t, &[]).await,
        new_set(&host, &t, &[]).await,
        new_set(&host, &t, &[]).await,
    );
    let obj = object(&host, &t, &base("Fb")).await;
    let (id, resource) = (
        obj["id"].as_str().unwrap(),
        obj["permissionResource"].as_str().unwrap(),
    );
    let body = json!({ "apiName": "Note", "label": "N", "kind": "text", "fieldAccess": [
        { "permissionSetKey": a, "read": true },
        { "permissionSetKey": b, "edit": true },
        { "permissionSetKey": c },
        { "permissionSetKey": "system_administrator", "read": true },
    ]});
    field(&host, &t, id, body).await.assert_status(201);
    let got = masks(resource, "Note").await;
    assert!(got.contains(&(a, READ)), "{got:?}");
    assert!(got.contains(&(b, READ | EDIT)), "{got:?}");
    assert!(got.iter().all(|(k, _)| *k != c), "{got:?}");
    // An explicit entry overrides the administrator default (Salesforce wizard).
    assert!(
        got.contains(&("system_administrator".into(), READ)),
        "{got:?}"
    );
    let audit: (serde_json::Value,) = sqlx::query_as(
        "SELECT new_value FROM custom_object_record_audit WHERE object_id = $1::uuid \
         AND target_type = 'field' ORDER BY created_at DESC LIMIT 1",
    )
    .bind(id)
    .fetch_one(&sql().await)
    .await
    .unwrap();
    assert!(
        audit.0["fieldAccess"].as_array().unwrap().len() >= 3,
        "{}",
        audit.0
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn bad_field_access_is_404_or_400_and_creates_nothing() {
    let host = host("acme");
    let t = admin(&host).await;
    let obj = object(&host, &t, &base("Fc")).await;
    let id = obj["id"].as_str().unwrap();
    let make = |access: Value| json!({ "apiName": "Bad", "label": "B", "kind": "text", "fieldAccess": access });
    let missing = field(
        &host,
        &t,
        id,
        make(json!([{ "permissionSetKey": "nope-set", "read": true }])),
    )
    .await;
    missing.assert_problem(404, "SET_NOT_FOUND");
    let cases = [
        (json!("x"), "/fieldAccess"),
        (json!([1]), "/fieldAccess/0"),
        (json!([{ "read": true }]), "/fieldAccess/0/permissionSetKey"),
        (
            json!([{ "permissionSetKey": "a", "read": "yes" }]),
            "/fieldAccess/0/read",
        ),
        (
            json!([{ "permissionSetKey": "a", "bogus": 1 }]),
            "/fieldAccess/0/bogus",
        ),
        (
            json!([{ "permissionSetKey": "a" }, { "permissionSetKey": "a" }]),
            "/fieldAccess/1/permissionSetKey",
        ),
    ];
    for (access, pointer) in cases {
        let res = field(&host, &t, id, make(access)).await;
        res.assert_problem(400, "VALIDATION_ERROR");
        assert!(
            res.pointers().contains(&pointer.to_string()),
            "{pointer}: {}",
            res.body
        );
    }
    let listed = call(
        Method::GET,
        &host,
        &format!("{ADMIN_PATH}/objects/{id}/fields"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(api_names(&listed.body), ["Name__c"]);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn field_access_naming_a_managed_set_is_409_and_creates_nothing() {
    let host = host("acme");
    let t = admin(&host).await;
    let managed = new_set(&host, &t, &[]).await;
    let n = sqlx::query(
        "UPDATE permission_sets SET managed_by_repo = true \
         WHERE key = $1 AND tenant_id = (SELECT id FROM tenants WHERE slug = 'acme')",
    )
    .bind(&managed)
    .execute(&sql().await)
    .await
    .unwrap()
    .rows_affected();
    assert_eq!(n, 1);
    let obj = object(&host, &t, &base("Fm")).await;
    let (id, resource) = (
        obj["id"].as_str().unwrap(),
        obj["permissionResource"].as_str().unwrap(),
    );
    let body = json!({ "apiName": "Note", "label": "N", "kind": "text", "fieldAccess": [
        { "permissionSetKey": managed, "read": true },
    ]});
    let res = field(&host, &t, id, body).await;
    res.assert_problem(409, "PERMISSION_SET_MANAGED");
    let detail = res.body["detail"].as_str().unwrap();
    assert!(
        detail.contains("solo lectura") && !detail.contains("deploy/tenants"),
        "{}",
        res.body
    );
    assert!(masks(resource, "Note__c").await.is_empty());
    let listed = call(
        Method::GET,
        &host,
        &format!("{ADMIN_PATH}/objects/{id}/fields"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(api_names(&listed.body), ["Name__c"]);
    assert!(
        masks(resource, "Name")
            .await
            .iter()
            .all(|(k, _)| *k != managed)
    );
}
