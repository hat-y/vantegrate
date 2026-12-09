//! Who may do what (S21, S24, ADR-0001 D29): the capability of every action, the owner-only
//! visibility stub with its `view_all` / `modify_all` bypass, tenant isolation.

use super::*;

/// The five routes with the action each needs: GET read, POST create, PATCH edit, delete and
/// restore both `delete` (restore is a soft-delete undo, D29).
const ROUTES: [(&str, &str); 5] = [
    ("get", "read"),
    ("create", "create"),
    ("patch", "edit"),
    ("delete", "delete"),
    ("restore", "delete"),
];

async fn call_route(host: &str, t: &str, object: &Value, route: &str, id: &str) -> Res {
    match route {
        "get" => get(host, t, object, id).await,
        "create" => create(host, t, object, json!({ "Name": "N" })).await,
        "patch" => patch(host, t, object, id, json!({ "Name": "M" })).await,
        other => action(host, t, object, id, other).await,
    }
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn every_action_needs_its_own_object_capability() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let res = resource(&obj);
    let record = id_of(&create_as_owner(&host, &admin, &obj).await);

    // `setup:manage` is not a record capability: a set that gains it after the object exists has
    // no grant on it (the creation-time default of T29 does not reach it).
    let late = new_user(&host, &admin).await;
    grant(&host, &admin, &late, &["setup:manage".to_string()]).await;
    for (route, action) in ROUTES {
        let denied = call_route(&host, &late, &obj, route, &record).await;
        denied.assert_problem(403, "FORBIDDEN");
        let detail = denied.body["detail"].as_str().unwrap();
        assert!(
            detail.contains(&format!("{res}:{action}")),
            "{route}: {detail}"
        );
    }
    // No session at all: 401 on every route.
    let one = format!("{}/{record}", records(&obj));
    for (method, path) in [
        (Method::GET, one.clone()),
        (Method::POST, records(&obj)),
        (Method::PATCH, one.clone()),
        (Method::POST, format!("{one}/delete")),
        (Method::POST, format!("{one}/restore")),
    ] {
        let body = Some(json!({ "data": { "Name": "N" } }));
        let res = call(method, &host, &path, None, body).await;
        res.assert_problem(401, "UNAUTHORIZED");
    }

    for allowed in ["read", "create", "edit", "delete"] {
        let user = new_user(&host, &admin).await;
        grant_on(&host, &admin, &user, &res, &[allowed]).await;
        for (route, needs) in ROUTES {
            let out = call_route(&host, &user, &obj, route, &record).await;
            if needs == allowed {
                // Allowed: anything but 403 (the record is somebody else's, so 404 or 201).
                assert_ne!(
                    out.status.as_u16(),
                    403,
                    "{allowed} on {route}: {}",
                    out.body
                );
            } else {
                out.assert_problem(403, "FORBIDDEN");
            }
        }
    }
    // A grant on another object does not help.
    let other = object(&host, &admin, &[]).await;
    let user = new_user(&host, &admin).await;
    grant_on(
        &host,
        &admin,
        &user,
        &resource(&other),
        &["read", "create", "edit", "delete"],
    )
    .await;
    for (route, _) in ROUTES {
        call_route(&host, &user, &obj, route, &record)
            .await
            .assert_problem(403, "FORBIDDEN");
    }
}

/// A record of `obj` made by a throwaway user that holds `create` (the admin has no grant).
async fn create_as_owner(host: &str, admin: &str, obj: &Value) -> Res {
    let owner = new_user(host, admin).await;
    grant_on(host, admin, &owner, &resource(obj), &["create"]).await;
    create(host, &owner, obj, json!({ "Name": "Owned" })).await
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn records_are_visible_to_their_owner_until_view_all_or_modify_all() {
    let host = host("acme");
    let admin = admin(&host).await;
    let obj = object(&host, &admin, &[]).await;
    let res = resource(&obj);
    let all = ["read", "create", "edit", "delete"];
    let (owner, peer) = (new_user(&host, &admin).await, new_user(&host, &admin).await);
    let (viewer, manager) = (new_user(&host, &admin).await, new_user(&host, &admin).await);
    grant_on(&host, &admin, &owner, &res, &all).await;
    grant_on(&host, &admin, &peer, &res, &all).await;
    grant_on(
        &host,
        &admin,
        &viewer,
        &res,
        &["read", "edit", "delete", "view_all"],
    )
    .await;
    grant_on(
        &host,
        &admin,
        &manager,
        &res,
        &["read", "edit", "delete", "modify_all"],
    )
    .await;

    let made = create(&host, &owner, &obj, json!({ "Name": "Mine" })).await;
    let id = id_of(&made);
    assert_eq!(made.body["ownerId"], sub(&owner).to_string());
    let unknown = Uuid::now_v7().to_string();

    // A peer with every action but no bypass: 404, the very same answer as for a missing id.
    let missing = get(&host, &peer, &obj, &unknown).await;
    missing.assert_problem(404, "RECORD_NOT_FOUND");
    for what in ["get", "patch", "delete", "restore"] {
        let hidden = match what {
            "get" => get(&host, &peer, &obj, &id).await,
            "patch" => patch(&host, &peer, &obj, &id, json!({ "Name": "x" })).await,
            other => action(&host, &peer, &obj, &id, other).await,
        };
        hidden.assert_problem(404, "RECORD_NOT_FOUND");
        assert_eq!(hidden.body["detail"], missing.body["detail"], "{what}");
    }
    // view_all reads but does not write.
    get(&host, &viewer, &obj, &id).await.assert_status(200);
    patch(&host, &viewer, &obj, &id, json!({ "Name": "x" }))
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    action(&host, &viewer, &obj, &id, "delete")
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    // modify_all writes (and reads: it implies view_all).
    get(&host, &manager, &obj, &id).await.assert_status(200);
    let changed = patch(&host, &manager, &obj, &id, json!({ "Name": "Managed" })).await;
    assert_eq!(changed.status, 200, "{}", changed.body);
    assert_eq!(
        changed.body["ownerId"],
        sub(&owner).to_string(),
        "owner unchanged"
    );
    assert_eq!(changed.body["lastModifiedBy"], sub(&manager).to_string());
    action(&host, &manager, &obj, &id, "delete")
        .await
        .assert_status(204);
    // A deleted record stays invisible to the peer, whatever the route says.
    action(&host, &peer, &obj, &id, "restore")
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    action(&host, &viewer, &obj, &id, "restore")
        .await
        .assert_problem(404, "RECORD_NOT_FOUND");
    action(&host, &manager, &obj, &id, "restore")
        .await
        .assert_status(204);
    // The owner keeps access to their own record.
    get(&host, &owner, &obj, &id).await.assert_status(200);
}

#[tokio::test]
#[ignore = "requires TENANCY_BASE_URL and TENANCY_ADMIN_DATABASE_URL"]
async fn tenants_never_see_each_others_objects_or_records() {
    let (acme, globex) = (host("acme"), host("globex"));
    let (a_admin, g_admin) = (admin(&acme).await, admin(&globex).await);
    let a = new_user(&acme, &a_admin).await;
    let g = new_user(&globex, &g_admin).await;
    let a_obj = object(&acme, &a_admin, &[]).await;
    let all = ["read", "create", "edit", "delete"];
    grant_on(&acme, &a_admin, &a, &resource(&a_obj), &all).await;
    let a_rec = id_of(&create(&acme, &a, &a_obj, json!({ "Name": "Acme" })).await);

    // The other tenant has no such object: 404 OBJECT_NOT_FOUND on every route.
    for what in ["get", "patch", "delete", "restore"] {
        let out = match what {
            "get" => get(&globex, &g, &a_obj, &a_rec).await,
            "patch" => patch(&globex, &g, &a_obj, &a_rec, json!({ "Name": "x" })).await,
            other => action(&globex, &g, &a_obj, &a_rec, other).await,
        };
        out.assert_problem(404, "OBJECT_NOT_FOUND");
    }
    // Same api name in globex (different object, own grant): the acme record id is unknown there.
    let body = json!({ "apiName": a_obj["apiName"].as_str().unwrap().trim_end_matches("__c"),
                       "label": "Rec", "pluralLabel": "Recs" });
    let made = call(
        Method::POST,
        &globex,
        &format!("{ADMIN_PATH}/objects"),
        Some(&g_admin),
        Some(body),
    )
    .await;
    made.assert_status(201);
    let g_obj = made.body;
    grant_on(&globex, &g_admin, &g, &resource(&g_obj), &all).await;
    for what in ["get", "patch", "delete", "restore"] {
        let out = match what {
            "get" => get(&globex, &g, &g_obj, &a_rec).await,
            "patch" => patch(&globex, &g, &g_obj, &a_rec, json!({ "Name": "x" })).await,
            other => action(&globex, &g, &g_obj, &a_rec, other).await,
        };
        out.assert_problem(404, "RECORD_NOT_FOUND");
    }
    // The acme record is untouched.
    assert_eq!(
        get(&acme, &a, &a_obj, &a_rec).await.body["data"]["Name"],
        "Acme"
    );

    // Superuser view: the row belongs to acme only.
    let pool = sql().await;
    let tenants: Vec<String> = sqlx::query_scalar(
        "SELECT t.slug FROM custom_object_records r JOIN tenants t ON t.id = r.tenant_id WHERE r.id = $1",
    )
    .bind(a_rec.parse::<Uuid>().unwrap())
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(tenants, ["acme"]);
}
