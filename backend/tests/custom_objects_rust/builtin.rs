//! System objects (S27), the seed route, the audit of definition changes, pagination and
//! malformed ids/keys.

use super::*;

const CORE: [(&str, &str, usize); 4] = [
    ("Category", "categories", 4),
    ("Customer", "customers", 12),
    ("Product", "products", 18),
    ("Order", "orders", 11),
];

/// `(target_type, operation, old_value, new_value, object_version, has_actor)`.
type AuditRow = (String, String, Option<String>, Option<String>, i32, bool);

pub(super) async fn by_name(host: &str, t: &str, api: &str) -> Res {
    let path = format!("{ADMIN_PATH}/objects/by-api-name/{api}");
    call(Method::GET, host, &path, Some(t), None).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_tenant_has_the_four_core_objects_independently() {
    let mut ids = Vec::new();
    for slug in ["acme", "globex"] {
        let host = host(slug);
        let t = admin(&host).await;
        for (api, resource, fields) in CORE {
            let res = by_name(&host, &t, api).await;
            let o = &res.assert_status(200).body;
            assert_eq!(
                (&o["isSystem"], &o["isActive"], &o["owd"]),
                (&json!(true), &json!(true), &json!("private")),
                "{o}"
            );
            assert_eq!(
                o["permissionResource"], resource,
                "S21 key object/{resource}: {o}"
            );
            let id = o["id"].as_str().unwrap().to_string();
            let list = call(
                Method::GET,
                &host,
                &format!("{ADMIN_PATH}/objects/{id}/fields"),
                Some(&t),
                None,
            )
            .await;
            assert_eq!(
                list.assert_status(200).body["total"],
                fields,
                "{api}: {}",
                list.body
            );
            let name = list.body["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|f| f["apiName"] == "Name");
            assert!(
                name.is_some_and(|n| n["required"] == true && n["kind"] == "text"),
                "{}",
                list.body
            );
            ids.push(id);
        }
        let discovered = call(
            Method::GET,
            &host,
            "/api/v1/objects?pageSize=100",
            Some(&t),
            None,
        )
        .await;
        let names = api_names(&discovered.body);
        for (api, _, _) in CORE {
            assert!(
                names.contains(&api.to_string()),
                "{api} discovered in {slug}"
            );
        }
    }
    let unique: std::collections::BTreeSet<_> = ids.iter().collect();
    assert_eq!(unique.len(), ids.len(), "each tenant has its own rows");
    // Product.familyId and Order's lookups point at objects that exist in the same tenant.
    let t = admin(&host("globex")).await;
    let product = by_name(&host("globex"), &t, "Product").await.body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let fields = call(
        Method::GET,
        &host("globex"),
        &format!("{ADMIN_PATH}/objects/{product}/fields"),
        Some(&t),
        None,
    )
    .await;
    let family = fields.body["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["apiName"] == "familyId")
        .unwrap()
        .clone();
    assert_eq!(
        (&family["kind"], &family["config"]),
        (&json!("lookup"), &json!({ "objectApiName": "Category" }))
    );
}

/// A tenant that has no definitions yet (created by SQL, not by `seed-dev`) with one admin.
pub(super) struct Bare {
    pub(super) host: String,
    pub(super) token: String,
    pub(super) pool: sqlx::PgPool,
    pub(super) tid: Uuid,
}

impl Bare {
    pub(super) async fn new() -> Bare {
        let pool = sql().await;
        let (tid, slug) = (Uuid::now_v7(), base("bare").to_ascii_lowercase());
        sqlx::query("INSERT INTO tenants (id, slug, name) VALUES ($1, $2, 'T10a bare')")
            .bind(tid)
            .bind(&slug)
            .execute(&pool)
            .await
            .unwrap();
        let (set, user) = (Uuid::now_v7(), Uuid::now_v7());
        let email = format!("{}@example.test", base("bare"));
        sqlx::query("INSERT INTO permission_sets (id, tenant_id, key, label) VALUES ($1, $2, 'adm', 'Admin')")
            .bind(set).bind(tid).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO permission_set_grants (id, tenant_id, permission_set_id, resource_type, resource_key, actions_mask) VALUES ($1, $2, $3, 'setup', 'setup', 512)")
            .bind(Uuid::now_v7()).bind(tid).bind(set).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO users (id, tenant_id, email, password_hash, display_name, is_active) SELECT $1, $2, $3, password_hash, 'Bare admin', true FROM users WHERE tenant_id = (SELECT id FROM tenants WHERE slug = 'acme') AND email = $4")
            .bind(user).bind(tid).bind(&email).bind(env("CONTRACT_USERNAME")).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO user_permission_sets (id, tenant_id, user_id, permission_set_id) VALUES ($1, $2, $3, $4)")
            .bind(Uuid::now_v7()).bind(tid).bind(user).bind(set).execute(&pool).await.unwrap();
        let host = host(&slug);
        let token = login(&host, &email, &env("CONTRACT_PASSWORD")).await;
        Bare {
            host,
            token,
            pool,
            tid,
        }
    }

    pub(super) async fn seed(&self) -> Res {
        let path = format!("{ADMIN_PATH}/seed-builtin");
        call(Method::POST, &self.host, &path, Some(&self.token), None).await
    }

    async fn count(&self, table: &str) -> i64 {
        let q = format!("SELECT count(*) FROM {table} WHERE tenant_id = $1");
        sqlx::query_scalar(&q)
            .bind(self.tid)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn seed_builtin_creates_missing_objects_and_fields_once_and_never_overwrites() {
    let fx = Bare::new().await;
    assert_eq!(fx.count("object_definitions").await, 0);
    let first = fx.seed().await;
    let b = &first.assert_status(200).body;
    assert_eq!(
        b["seeded"],
        json!({ "category": true, "customer": true, "product": true, "order": true }),
        "{b}"
    );
    assert_eq!(
        (b["fieldsInserted"].as_i64(), b["fieldsUpgraded"].as_i64()),
        (Some(4 + 12 + 18 + 11), Some(0)),
        "{b}"
    );
    assert_eq!(b["objectsAlreadyPresent"], json!([]), "{b}");
    assert_eq!(
        (
            fx.count("object_definitions").await,
            fx.count("field_definitions").await
        ),
        (4, 45)
    );
    assert_eq!(
        fx.count("custom_object_record_audit").await,
        4 + 41,
        "one audit row per object and explicit field created (Name is part of the object)"
    );

    let second = fx.seed().await;
    assert_eq!(
        second.assert_status(200).body["fieldsInserted"],
        0,
        "{}",
        second.body
    );
    assert_eq!(
        second.body["objectsAlreadyPresent"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    assert_eq!(
        (
            fx.count("object_definitions").await,
            fx.count("field_definitions").await
        ),
        (4, 45)
    );

    // An admin edit survives a re-seed; a field removed behind the API's back is put back.
    let customer = by_name(&fx.host, &fx.token, "Customer").await.body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let patch = json!({ "label": "Mi cliente" });
    call(
        Method::PATCH,
        &fx.host,
        &format!("{ADMIN_PATH}/objects/{customer}"),
        Some(&fx.token),
        Some(patch),
    )
    .await
    .assert_status(200);
    sqlx::query("DELETE FROM field_definitions WHERE tenant_id = $1 AND api_name = 'phone'")
        .bind(fx.tid)
        .execute(&fx.pool)
        .await
        .unwrap();
    let third = fx.seed().await;
    assert_eq!(
        third.assert_status(200).body["fieldsInserted"],
        1,
        "{}",
        third.body
    );
    assert_eq!(
        by_name(&fx.host, &fx.token, "Customer").await.body["label"],
        "Mi cliente"
    );
    assert_eq!(fx.count("field_definitions").await, 45);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn a_custom_object_that_takes_a_system_resource_blocks_the_seed_with_a_conflict() {
    let fx = Bare::new().await;
    let body = json!({ "apiName": "Customers", "label": "C", "pluralLabel": "Cs" });
    let path = format!("{ADMIN_PATH}/objects");
    call(Method::POST, &fx.host, &path, Some(&fx.token), Some(body))
        .await
        .assert_status(201);
    fx.seed().await.assert_problem(409, "OBJECT_ALREADY_EXISTS");
    assert_eq!(
        fx.count("object_definitions").await,
        1,
        "the failed seed wrote nothing"
    );
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn definition_changes_are_audited_and_rejected_changes_are_not() {
    let fx = Bare::new().await;
    fx.seed().await.assert_status(200);
    let base_rows = fx.count("custom_object_record_audit").await;
    let (host, t) = (&fx.host, &fx.token);
    let obj = object(host, t, "Audited").await;
    let id = obj["id"].as_str().unwrap();
    let f = field(
        host,
        t,
        id,
        json!({ "apiName": "F", "label": "F", "kind": "text" }),
    )
    .await;
    let fid = f.assert_status(201).body["id"]
        .as_str()
        .unwrap()
        .to_string();
    let o = format!("{ADMIN_PATH}/objects/{id}");
    call(
        Method::PATCH,
        host,
        &o,
        Some(t),
        Some(json!({ "label": "New" })),
    )
    .await
    .assert_status(200);
    call(
        Method::PATCH,
        host,
        &format!("{o}/fields/{fid}"),
        Some(t),
        Some(json!({ "label": "G" })),
    )
    .await
    .assert_status(200);
    for op in [
        format!("{o}/fields/{fid}/disable"),
        format!("{o}/fields/{fid}/restore"),
        format!("{o}/disable"),
        format!("{o}/restore"),
    ] {
        call(Method::POST, host, &op, Some(t), None)
            .await
            .assert_status(204);
    }
    let rows: Vec<AuditRow> = sqlx::query_as(
        "SELECT target_type, operation, old_value::text, new_value::text, object_version, actor_id IS NOT NULL \
         FROM custom_object_record_audit WHERE tenant_id = $1 AND object_id = $2 ORDER BY id",
    )
    .bind(fx.tid).bind(Uuid::parse_str(id).unwrap()).fetch_all(&fx.pool).await.unwrap();
    let ops: Vec<_> = rows.iter().map(|r| (r.0.as_str(), r.1.as_str())).collect();
    assert_eq!(
        ops,
        [
            ("object", "create"),
            ("field", "create"),
            ("object", "update"),
            ("field", "update"),
            ("field", "disable"),
            ("field", "restore"),
            ("object", "disable"),
            ("object", "restore"),
        ]
    );
    assert!(rows.iter().all(|r| r.5), "every change names its actor");
    assert!(
        rows[0].2.is_none()
            && rows[0]
                .3
                .as_deref()
                .unwrap()
                .contains("\"apiName\": \"Audited__c\""),
        "{:?}",
        rows[0]
    );
    assert!(
        rows[2]
            .2
            .as_deref()
            .unwrap()
            .contains("\"label\": \"Rust\""),
        "old snapshot: {:?}",
        rows[2]
    );
    assert!(
        rows[2].3.as_deref().unwrap().contains("\"label\": \"New\""),
        "new snapshot: {:?}",
        rows[2]
    );
    let versions: Vec<i32> = rows.iter().map(|r| r.4).collect();
    assert!(
        versions.windows(2).all(|w| w[0] <= w[1]),
        "the version never goes back: {versions:?}"
    );

    // Rejected writes leave no trace.
    let before = fx.count("custom_object_record_audit").await;
    let customer = by_name(host, t, "Customer").await.body["id"]
        .as_str()
        .unwrap()
        .to_string();
    call(
        Method::POST,
        host,
        &format!("{ADMIN_PATH}/objects/{customer}/disable"),
        Some(t),
        None,
    )
    .await
    .assert_problem(403, "BUILTIN_OBJECT_NOT_DISABLEABLE");
    call(Method::POST, host, &format!("{o}/restore"), Some(t), None)
        .await
        .assert_problem(409, "OBJECT_ALREADY_ACTIVE");
    field(
        host,
        t,
        id,
        json!({ "apiName": "F", "label": "dup", "kind": "text" }),
    )
    .await
    .assert_problem(409, "FIELD_ALREADY_EXISTS");
    field(
        host,
        t,
        id,
        json!({ "apiName": "Bad", "label": "x", "kind": "picklist" }),
    )
    .await
    .assert_problem(400, "VALIDATION_ERROR");
    assert_eq!(fx.count("custom_object_record_audit").await, before);
    assert!(before > base_rows);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn pagination_bounds_and_malformed_ids_and_keys_are_client_errors() {
    let host = host("acme");
    let t = admin(&host).await;
    for q in [
        "pageSize=0",
        "pageSize=101",
        "page=0",
        "page=-1",
        "page=x",
        "pageSize=1.5",
        "includeInactive=maybe",
    ] {
        let res = call(
            Method::GET,
            &host,
            &format!("{ADMIN_PATH}/objects?{q}"),
            Some(&t),
            None,
        )
        .await;
        res.assert_problem(400, "VALIDATION_ERROR");
    }
    let one = call(
        Method::GET,
        &host,
        &format!("{ADMIN_PATH}/objects?page=1&pageSize=1"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(
        one.assert_status(200).body["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(one.body["total"].as_i64().unwrap() >= 4);
    let far = call(
        Method::GET,
        &host,
        &format!("{ADMIN_PATH}/objects?page=100000"),
        Some(&t),
        None,
    )
    .await;
    assert_eq!(far.assert_status(200).body["items"], json!([]));

    let long = "a".repeat(5000);
    for key in [
        "%00",
        "a%00b",
        "caf%C3%A9",
        "a%20b",
        long.as_str(),
        "Customer%00",
        "customer",
        "CUSTOMER__c",
    ] {
        for path in [
            format!("{ADMIN_PATH}/objects/by-api-name/{key}"),
            format!("/api/v1/objects/{key}/schema"),
        ] {
            let res = call(Method::GET, &host, &path, Some(&t), None).await;
            assert!(
                res.status.is_client_error(),
                "{path}: {} {}",
                res.status,
                res.body
            );
            assert!(
                res.status.as_u16() == 404 || res.status.as_u16() == 400,
                "{path}: {}",
                res.status
            );
        }
    }
    for id in [
        "%00",
        "00000000-0000-0000-0000-000000000000",
        "0190F3A8-7B1E-7C2D-8A3B-1234567890AB",
        long.as_str(),
    ] {
        let res = call(
            Method::GET,
            &host,
            &format!("{ADMIN_PATH}/objects/{id}"),
            Some(&t),
            None,
        )
        .await;
        res.assert_problem(404, "OBJECT_NOT_FOUND");
    }
    // Unknown methods and unversioned paths are the router's problems, not handler errors.
    call(
        Method::DELETE,
        &host,
        &format!("{ADMIN_PATH}/objects/{}", Uuid::now_v7()),
        Some(&t),
        None,
    )
    .await
    .assert_problem(405, "METHOD_NOT_ALLOWED");
    call(
        Method::GET,
        &host,
        "/api/admin/custom-objects/objects",
        Some(&t),
        None,
    )
    .await
    .assert_problem(404, "NOT_FOUND");
}
